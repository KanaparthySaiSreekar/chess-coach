// The opening drill (features D3, D4; CONTENT §7; COACH §6.5; PLAN WP 8.8). One card per position of
// mine in the owner's live repertoires, scheduled by FSRS like the other drills. A new card is shown
// first: the move, its why and the opponent's idea (written per position and checked by V3), and the
// replies prepared after it; the owner plays the move to take it in. A card due again is asked: the
// owner plays the move. Right: the replies; now and then "why this move?" (the owner says it in their
// own words, then sees the written why and says whether they had it). Wrong: the move is shown with
// its why, and the owner plays it before going on.
//
// The cards are made from live lines only (the review screen's approval), and only down to the
// owner's depth. Nothing on a card is made up here: moves and words come from gated lines.
//
// Whole lines (D14, WP 8.20) is the other way through the same cards, and the default: the app plays
// the opponent's moves and the owner plays theirs, from the line's first move. The owner is asked
// before anything is shown, also for a move never met (a setting shows those first, then asks the line
// again from memory). A wrong move is tried again once; then, or when the owner asks, the move is
// shown. Every position answered is the same card as in the other drill, on the same schedule, so
// nothing is learned twice.

import { START_FEN, asksWhy, describeMove, drillLines, gateV1Opening, gateV6, isCardMove, lineSteps, mustPosition, openingCardKey, openingCards, pickLine, plainText, positionKey, trapCard, uciToMove, type ContentItem, type DrillLine, type DrillLineState, type Grade, type Licence, type OpeningCard, type OpeningMoveResult, type OpeningRunView, type OpeningScope, type OpeningView, type RepLine, type TrapItem } from '@chess-coach/core';
import type { Db } from './db.ts';
import { DrillDeck, type PickOptions, type Stored } from './drill-deck.ts';

export type OpeningEvent =
  | { kind: 'opening_new'; card: OpeningCard }
  | { kind: 'opening_miss'; card: OpeningCard; played: string }
  | { kind: 'opening_why'; card: OpeningCard; words: string };

export type OpeningTrainerOptions = {
  db: Db;
  schedule: () => { reviewCap: number; maxDays: number };
  /** fair play: is this position off limits? */
  guard: (fens: string[]) => string | null;
  /** how many of my moves the owner's level drills */
  depthMoves: () => number;
  /** "why this move?" every this many right answers on a card (0: never) */
  whyEvery: () => number;
  /** how often players at the owner's level play each reply after a position, from the explorer's kept answers (no call) */
  replyShares?: (fen: string) => ReadonlyMap<string, number> | null;
  /** new cards a day (D11): a big repertoire comes in a few positions at a time */
  newPerDay?: () => number;
  storedUnderData: boolean;
  onChange: () => void;
  /** what the coach may want to know (a new card, a miss, the owner's words for the why) */
  onEvent?: (e: OpeningEvent) => void;
  now?: () => Date;
  /** what Practice is (D14): whole lines, or single positions (the default when not given) */
  drill?: () => 'lines' | 'positions';
  /** a move never met (D14): asked like any other, or shown first (the default when not given) */
  newMoves?: () => 'ask' | 'show';
  /** whole lines: how long the board rests before the opponent's move (ms) */
  replyMs?: number;
  /** whole lines: the coach is about to say something on this position, so the line waits for the owner to go on */
  hold?: () => boolean;
};


/** The name a line without a chapter is listed under. */
const NO_CHAPTER = 'All lines';

/** A line with the key of the card at each of the owner's moves (in step with `steps`; empty at the opponent's). */
type PracticeLine = DrillLine & { cardKeys: string[] };

/** A line being played. */
type Run = {
  /** when this go at it began (ms) */
  since: number;
  line: PracticeLine;
  why: 'due' | 'new' | 'again';
  pass: 'learn' | 'memory';
  /** the step on the board: the owner's move asked, or the opponent's about to be played */
  at: number;
  cards: Map<number, Stored<OpeningCard>>;
  results: Map<number, OpeningMoveResult>;
  ids: number[];
  /** on the owner's move now: wrong tries */
  slips: number;
  /** after a miss, or while the coach speaks: the line waits for the owner */
  waits: boolean;
  prev?: OpeningRunView['prev'];
};

export class OpeningTrainer {
  view: OpeningView;
  private card: Stored<OpeningCard> | null = null;
  private missed = false;
  private whyMissed = false;
  private hinted = false;
  private startedAt = 0;
  private run: Run | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** the live lines to practise whole, by repertoire: all of them, and chapter by chapter (made by sync) */
  private lines = new Map<number, { all: PracticeLine[]; chapters: Map<string, PracticeLine[]> }>();
  private lastLine: string | undefined;
  private readonly stepsKept = new Map<string, ReturnType<typeof lineSteps>>();
  private readonly deck: DrillDeck<OpeningCard>;
  private readonly o: OpeningTrainerOptions;

  constructor(o: OpeningTrainerOptions) {
    this.o = o;
    this.deck = new DrillDeck<OpeningCard>({ db: o.db, type: 'opening', schedule: o.schedule, guard: o.guard, now: o.now });
    this.view = this.idle();
  }

  private idle(problem?: string): OpeningView {
    const s = this.scope();
    const you = (s.repertoire !== null && this.o.db.repertoire(s.repertoire)?.colour) || 'white';
    return { status: 'idle', drill: this.drill(), fen: START_FEN, you, line: [], startFen: START_FEN, tries: 0, ...this.counts(), problem, scopes: this.scopes() };
  }

  /** Whole lines or single positions; a trap is always a single position. */
  private drill(): 'lines' | 'positions' {
    return this.scope().traps ? 'positions' : (this.o.drill?.() ?? 'positions');
  }

  /** Is a move never met shown before it is asked? */
  private showsFirst(): boolean {
    return (this.o.newMoves?.() ?? 'show') === 'show';
  }

  private set(view: Partial<OpeningView>) {
    this.view = { ...this.view, ...view, ...this.counts() };
    this.o.onChange();
  }

  /** What the sitting draws from (D11): one repertoire and some of its chapters, or everything (the traps only then). */
  scope(): OpeningScope {
    const s = this.o.db.syncGet<OpeningScope>('openings.scope')?.value;
    return s && (s.repertoire === null || this.o.db.repertoire(s.repertoire)) ? s : { repertoire: null };
  }

  setScope(repertoire: number | null, chapters?: string[], traps = false) {
    const s: OpeningScope = { repertoire: repertoire !== null && this.o.db.repertoire(repertoire) ? repertoire : null, chapters: repertoire !== null && chapters?.length ? chapters : undefined, ...(traps && repertoire === null ? { traps: true } : {}) };
    this.o.db.syncSet('openings.scope', s);
    this.stopRun();
    this.card = null;
    this.view = this.idle();
    this.o.onChange();
  }

  /** The start of today, for the day's new cards. */
  private today(): string {
    const d = new Date(this.deck.now());
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  private picking(): PickOptions<OpeningCard> {
    const s = this.scope();
    const perDay = this.o.newPerDay?.() ?? Infinity;
    return {
      filter: s.traps ? (it) => !!it.body.trap : s.repertoire === null ? undefined : (it) => it.body.repertoire === s.repertoire && !it.body.trap && (!s.chapters?.length || (it.body.chapters ?? [NO_CHAPTER]).some((c) => s.chapters!.includes(c))),
      // new cards in the repertoire's teaching order: chapter by chapter, the first lines' first moves first
      freshOrder: (a, b) => a.body.repertoire - b.body.repertoire || (a.body.order ?? 1e9) - (b.body.order ?? 1e9) || a.id - b.id,
      // the traps are a handful, chosen on purpose: the day's limit is for the lines
      newLeft: s.traps ? Infinity : Math.max(0, perDay - this.o.db.firstAnsweredSince('opening', this.today())),
    };
  }

  private counts(): Pick<OpeningView, 'ready' | 'due' | 'left' | 'scope' | 'newToday' | 'newPerDay' | 'traps' | 'lines' | 'depth'> {
    const perDay = this.o.newPerDay?.();
    const lines = this.drill() === 'lines' ? this.scopeLines() : undefined;
    return {
      ...this.deck.counts(this.picking()),
      scope: this.scope(),
      newToday: this.o.db.firstAnsweredSince('opening', this.today()),
      newPerDay: perDay,
      traps: this.o.db.listContent({ status: 'live', type: 'trap', limit: 1000 }).length,
      ...(lines ? { lines: { total: lines.length, learned: this.learned(lines) }, depth: this.o.depthMoves() } : {}),
    };
  }

  /** The lines the choice holds, in teaching order. */
  private scopeLines(): PracticeLine[] {
    const s = this.scope();
    if (s.repertoire === null) return [...this.lines.values()].flatMap((r) => r.all);
    const r = this.lines.get(s.repertoire);
    if (!r) return [];
    return s.chapters?.length ? s.chapters.flatMap((c) => r.chapters.get(c) ?? []) : r.all;
  }

  /** How many of these lines have been played through from memory without a slip. */
  private learned(lines: readonly PracticeLine[]): number {
    const runs = new Map<number, ReturnType<Db['lineRuns']>>();
    let n = 0;
    for (const l of lines) {
      let r = runs.get(l.repertoire);
      if (!r) runs.set(l.repertoire, (r = this.o.db.lineRuns(l.repertoire)));
      if (r.get(l.key)?.clean) n++;
    }
    return n;
  }

  /** The repertoires there are cards for, chapter by chapter (a card counts under its first chapter), with how many are new and due. */
  private scopes(): OpeningView['scopes'] {
    const asked = this.o.db.attempted('opening');
    const due = new Set(this.o.db.dueCards(this.deck.now().toISOString(), ['opening']).map((d) => d.id));
    const out = new Map<number, NonNullable<OpeningView['scopes']>[number]>();
    const order = new Map<NonNullable<OpeningView['scopes']>[number]['chapters'][number], number>();
    for (const it of this.o.db.listContent({ status: 'live', type: 'opening', limit: 100_000 }) as unknown as Stored<OpeningCard>[]) {
      const c = it.body;
      if (c.trap) continue;
      let r = out.get(c.repertoire);
      if (!r) {
        const rep = this.o.db.repertoire(c.repertoire);
        if (!rep) continue;
        out.set(c.repertoire, (r = { id: rep.id, name: rep.name, colour: rep.colour, lines: 0, learned: 0, chapters: [] }));
      }
      const name = c.chapters?.[0] ?? NO_CHAPTER;
      let ch = r.chapters.find((x) => x.name === name);
      if (!ch) r.chapters.push((ch = { name, cards: 0, fresh: 0, due: 0, lines: 0, learned: 0 }));
      order.set(ch, Math.min(order.get(ch) ?? 1e9, c.order ?? 1e9));
      ch.cards++;
      if (!asked.has(it.id)) ch.fresh++;
      if (due.has(it.id)) ch.due++;
    }
    for (const r of out.values()) {
      r.chapters.sort((a, b) => order.get(a)! - order.get(b)!);
      const held = this.lines.get(r.id);
      if (!held) continue;
      r.lines = held.all.length;
      r.learned = this.learned(held.all);
      // a chapter whose every position belongs first to another one has lines all the same
      for (const [name, lines] of held.chapters) {
        let ch = r.chapters.find((x) => x.name === name);
        if (!ch) r.chapters.push((ch = { name, cards: 0, fresh: 0, due: 0, lines: 0, learned: 0 }));
        ch.lines = lines.length;
        ch.learned = this.learned(lines);
      }
    }
    return [...out.values()];
  }

  /**
   * Make the cards from the live lines of every repertoire: one per position of mine down to the
   * owner's depth. A card whose position is no longer in a live line is put aside (status draft), with
   * its schedule and answers, and comes back as it was if the line does (WP 8.11).
   */
  sync(): { cards: number; added: number; removed: number } {
    const db = this.o.db;
    const wanted = new Map<string, { card: OpeningCard; source: string; licence: Licence; level: string }>();
    this.lines = new Map();
    for (const r of db.repertoires()) {
      const rep = db.repertoire(r.id)!;
      const live = db.repertoireItems<RepLine>(r.id).filter((x) => x.status === 'live').map((x) => x.body);
      if (!live.length) continue;
      this.lines.set(r.id, this.practiceLines(r.id, live));
      for (const card of openingCards(r.id, live, db.repTexts(r.id), this.o.depthMoves())) wanted.set(openingCardKey(card), { card, source: rep.source, licence: rep.licence as Licence, level: rep.level ?? '400–700' });
    }
    // the trap pack's live traps are cards too (WP 8.9)
    for (const t of db.listContent({ status: 'live', type: 'trap', limit: 1000 }) as unknown as (ContentItem<TrapItem> & { id: number })[]) {
      const card = trapCard(t.body);
      wanted.set(openingCardKey(card), { card, source: t.source, licence: t.licence, level: t.level ?? '400–700' });
    }
    const existing = db.contentKeys('opening');
    const shown = new Set(existing.filter((e) => e.status !== 'draft').map((e) => e.key));
    let added = 0;
    for (const [key, w] of wanted) {
      if (!shown.has(key)) added++;
      const item: ContentItem<OpeningCard> = { type: 'opening', status: 'draft', source: w.source, licence: w.licence, level: w.level, engine: 'from live repertoire lines (V1–V7 passed)', gates: [], body: w.card };
      this.deck.save(key, item, [gateV1Opening(w.card), gateV6(item, { storedUnderData: this.o.storedUnderData, engineRan: true })]);
    }
    let removed = 0;
    for (const e of existing) {
      if (wanted.has(e.key) || e.status === 'draft') continue;
      if (this.card?.id === e.id) this.card = null;
      // a line being played that is not live any more ends there
      if (this.run && [...this.run.cards.values()].some((c) => c.id === e.id)) {
        this.stopRun();
        this.card = null;
        this.view = this.idle();
      }
      // put aside, not deleted: if its line comes back (re-approved, re-validated), the card comes back with its schedule and history
      db.setContentStatus(e.id, 'draft');
      removed++;
    }
    if (this.view.status === 'idle') this.view = this.idle(this.view.problem);
    this.o.onChange();
    return { cards: wanted.size, added, removed };
  }

  // ------------------------------------------------------------ whole lines (D14)

  /** A repertoire's live lines as they are practised: all of them, and chapter by chapter, in teaching order. */
  private practiceLines(repertoire: number, live: readonly RepLine[]): { all: PracticeLine[]; chapters: Map<string, PracticeLine[]> } {
    const depth = this.o.depthMoves();
    const stepsOf = (line: RepLine) => {
      const key = `${line.colour}|${line.startFen}|${line.moves.join(' ')}`;
      let steps = this.stepsKept.get(key);
      if (!steps) this.stepsKept.set(key, (steps = lineSteps(line)));
      return steps;
    };
    const made = (lines: readonly RepLine[]): PracticeLine[] =>
      drillLines(repertoire, lines, depth, stepsOf).map((l) => ({ ...l, cardKeys: l.steps.map((s) => (s.mine ? openingCardKey({ repertoire, key: positionKey(s.fenBefore) }) : '')) }));
    const by = new Map<string, RepLine[]>();
    for (const line of [...live].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9))) by.set(line.chapter ?? NO_CHAPTER, [...(by.get(line.chapter ?? NO_CHAPTER) ?? []), line]);
    return { all: made(live), chapters: new Map([...by].map(([name, lines]) => [name, made(lines)])) };
  }

  /** The next line: see `pickLine`. Nothing from a game still being played. */
  private nextLine(learnNew: boolean): { ok: true } | { ok: false; reason: string } {
    const db = this.o.db;
    const ids = new Map(db.contentKeys('opening').filter((k) => k.status === 'live').map((k) => [k.key, k.id]));
    const asked = db.attempted('opening');
    const due = new Set(db.dueCards(this.deck.now().toISOString(), ['opening']).map((d) => d.id));
    const runs = new Map([...this.lines.keys()].map((id) => [id, db.lineRuns(id)]));
    const stateOf = (l: PracticeLine): DrillLineState => {
      const mine = l.cardKeys.filter(Boolean).map((k) => ids.get(k)!);
      return { due: mine.filter((id) => due.has(id)).length, fresh: mine.filter((id) => !asked.has(id)).length, last: runs.get(l.repertoire)?.get(l.key)?.last };
    };
    // every move of the owner's has its live card (one quarantined by its own check leaves the line out)
    const lines = this.scopeLines().filter((l) => l.cardKeys.every((k) => !k || ids.has(k)));
    const newLeft = this.picking().newLeft ?? Infinity;
    const out = new Set<string>();
    let blocked: string | null = null;
    for (;;) {
      const pick = pickLine(lines.filter((l) => !out.has(l.key)), stateOf, { newLeft, learnNew, not: this.lastLine });
      if (!pick) break;
      const line = pick.line;
      const guarded = this.o.guard(line.steps.map((s) => s.fenBefore));
      const cards = new Map(line.steps.flatMap((s, i) => (s.mine ? [[i, db.getContent(ids.get(line.cardKeys[i]!)!) as unknown as Stored<OpeningCard>] as const] : [])));
      if (guarded || [...cards].some(([i, c]) => c.body.move.uci !== line.steps[i]!.uci)) {
        blocked ??= guarded;
        out.add(line.key);
        continue;
      }
      this.lastLine = line.key;
      this.run = { since: Date.now(), line, why: pick.why, pass: stateOf(line).fresh && this.showsFirst() ? 'learn' : 'memory', at: -1, cards, results: new Map(), ids: [], slips: 0, waits: false };
      this.card = null;
      this.view = { ...this.idle(), fen: line.startFen, you: line.colour, startFen: line.startFen, repertoire: db.repertoire(line.repertoire)?.name, chapter: this.chapterOf(line) };
      this.advance();
      return { ok: true };
    }
    this.card = null;
    const problem =
      blocked ??
      (lines.length
        ? `That is today's ${this.o.newPerDay?.() ?? ''} new positions. The rest come tomorrow, or learn another line now.`
        : this.scope().repertoire !== null
          ? 'Nothing to practise in this choice yet: none of its lines are live.'
          : 'Nothing to practise yet: none of your lines are live.');
    this.view = this.idle(problem);
    this.o.onChange();
    return { ok: false, reason: problem };
  }

  /** The chapter a line is practised under: the one chosen, else the one it is taught in first. */
  private chapterOf(line: PracticeLine): string | undefined {
    const chosen = this.scope().chapters;
    return line.chapters.find((c) => chosen?.includes(c)) ?? line.chapters[0];
  }

  private stopRun() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.run = null;
  }

  /** The line as the page sees it, with the first `played` steps on the board: nothing to come is in it. */
  private runView(played: number, more: Partial<OpeningRunView> = {}): OpeningRunView {
    const r = this.run!;
    const last = played > 0 ? r.line.steps[played - 1]!.uci : undefined;
    return {
      since: r.since,
      why: r.why,
      pass: r.pass,
      moves: r.line.steps.slice(0, played).map((s, i) => ({ san: s.san, mine: s.mine, result: r.results.get(i) })),
      total: r.line.cardKeys.filter(Boolean).length,
      lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : undefined,
      prev: r.prev,
      ids: r.ids,
      waits: r.waits || undefined,
      ...more,
    };
  }

  /** The line changes on the page (the counts stay as they are: they move when a position is answered). */
  private show(view: Partial<OpeningView>) {
    this.view = { ...this.view, ...view };
    this.o.onChange();
  }

  /** The next step of the line: the opponent's move after a moment, the owner's asked, or the end. */
  private advance() {
    const run = this.run;
    if (!run) return;
    const step = run.line.steps[++run.at];
    run.waits = false;
    if (!step) return this.passOver();
    if (step.mine) return this.askStep();
    // the opponent's move: the board rests as it stands, then the move is played
    const before = run.line.steps[run.at - 1];
    this.show({ status: 'reply', ...(before ? { after: step.fenBefore } : { id: undefined, fen: step.fenBefore, after: undefined, line: [], ...this.hidden() }), played: undefined, run: this.runView(run.at) });
    const go = () => {
      this.timer = null;
      if (this.run === run) this.advance();
    };
    if (!this.o.replyMs) return go();
    this.timer = setTimeout(go, this.o.replyMs);
  }

  /** What the view of a move shown leaves behind, taken off when the next one is asked. */
  private hidden(): Partial<OpeningView> {
    return { move: undefined, why: undefined, idea: undefined, wordsBy: undefined, replies: undefined, after: undefined, played: undefined, punish: undefined, book: undefined, strong: undefined, hintAt: undefined };
  }

  /** The owner's move: shown first when the position is new (and the line is being learned), else asked. */
  private askStep() {
    const run = this.run!;
    const item = run.cards.get(run.at)!;
    const step = run.line.steps[run.at]!;
    // the position as this line reaches it (a card's own line may be another move order)
    this.card = { ...item, body: { ...item.body, fen: step.fenBefore, line: run.line.steps.slice(0, run.at).map((s) => s.san), startFen: run.line.startFen } };
    this.missed = false;
    run.slips = 0;
    this.hinted = false;
    if (!run.ids.includes(item.id)) run.ids = [...run.ids, item.id];
    this.startedAt = Date.now();
    const c = this.card.body;
    const isNew = run.pass === 'learn' && !this.o.db.attemptsOf(item.id).length;
    this.show({ ...this.hidden(), status: isNew ? 'learn' : 'ask', id: item.id, since: this.startedAt, fen: c.fen, you: c.colour, line: c.line, startFen: c.startFen, book: c.book, strong: c.strong, punish: c.punish, ...(isNew ? this.shown(c) : {}), run: this.runView(run.at) });
  }

  /** A move on the board while a line is played. */
  private runMove(uci: string, san: string) {
    const run = this.run!;
    const v = this.view;
    const c = this.card!.body;
    if (isCardMove(c, uci)) return void this.stepDone();
    if (v.status !== 'ask') return this.show({ tries: v.tries + 1 });
    run.slips++;
    // a second wrong move: the line's move is shown, and the owner plays it before going on
    if (run.slips >= 2) return this.reveal(san);
    this.show({ played: san, tries: v.tries + 1, run: this.runView(run.at, { slipAt: uci.slice(2, 4) }) });
  }

  /** The move is shown (after a miss, or because the owner asked); they play it before going on. */
  private reveal(played?: string) {
    const c = this.card!.body;
    this.missed = true;
    this.show({ status: 'wrong', played, hintAt: undefined, tries: this.view.tries + 1, ...this.shown(c), trap: this.trapView(c), ...(this.run ? { run: this.runView(this.run.at) } : {}) });
    if (played) this.o.onEvent?.({ kind: 'opening_miss', card: c, played });
  }

  /** A hint, in either drill: which piece moves; asked again, the move. */
  hint() {
    if (!this.card || this.view.status !== 'ask') return;
    if (this.hinted) return this.reveal();
    this.hinted = true;
    this.show({ played: undefined, hintAt: this.card.body.move.uci.slice(0, 2), ...(this.run ? { run: this.runView(this.run.at) } : {}) });
  }

  /** The owner gives up on this move: it is shown, and they play it. */
  showMove() {
    if (this.card && this.view.status === 'ask') this.reveal();
  }

  /**
   * The owner's move is played: how it went is kept with its card (a new position, one due again, or
   * one that went wrong; a right answer ahead of its day is practice and moves nothing), and the line
   * goes on, unless there is something to read first.
   */
  private async stepDone() {
    const run = this.run!;
    const item = this.card!;
    const at = run.at;
    const result: OpeningMoveResult = this.view.status === 'learn' ? 'new' : this.missed ? 'missed' : run.slips || this.hinted ? 'slip' : 'right';
    run.results.set(at, result);
    const out = this.shown(item.body);
    run.prev = { san: item.body.move.san, why: out.why, idea: out.idea, wordsBy: out.wordsBy };
    this.show({ status: 'right', played: undefined, ...out, run: this.runView(at + 1) });
    const db = this.o.db;
    const stored = db.getCard(item.id);
    if (result !== 'right' || !stored || stored.dueAt <= this.deck.now().toISOString()) {
      const grade: Grade = result === 'missed' ? 'again' : result === 'slip' ? 'hard' : 'good';
      db.addAttempt({ contentId: item.id, result: result === 'missed' ? 'shown' : 'solved', hints: this.hinted ? 1 : 0, misses: run.slips, ms: Date.now() - this.startedAt, again: false });
      await this.deck.grade(item.id, grade);
      db.logEvent('opening_card', { id: item.id, grade, line: true });
    }
    if (this.run !== run || run.at !== at) return;
    if (result === 'missed' || this.o.hold?.()) {
      run.waits = true;
      return this.set({ run: this.runView(at + 1) });
    }
    this.set({});
    this.advance();
  }

  /** The end of the line: a new one comes again from memory; one played from memory is recorded. */
  private passOver() {
    const run = this.run!;
    const n = run.line.steps.length;
    run.at = n;
    if (run.pass === 'learn') return this.show({ status: 'memory', run: this.runView(n) });
    const clean = [...run.results.values()].every((r) => r === 'right');
    this.o.db.addLineRun(run.line.repertoire, run.line.key, clean, this.deck.now().toISOString());
    this.o.db.logEvent('opening_line', { repertoire: run.line.repertoire, line: run.line.steps.map((s) => s.san).join(' '), clean });
    this.set({ status: 'done', run: this.runView(n), scopes: this.scopes() });
  }

  /** Go on: after reading what a miss showed, or from a new line shown to the same line from memory. */
  goOn() {
    const run = this.run;
    if (!run) return;
    if (this.view.status === 'right' && run.waits) return this.advance();
    if (this.view.status === 'memory') return this.fromTheStart('memory');
  }

  /** The same line again, from its first move (over: from memory; still being shown: shown again from there). */
  again() {
    const run = this.run;
    if (run) this.fromTheStart(this.view.status === 'done' || this.view.status === 'memory' ? 'memory' : run.pass);
  }

  private fromTheStart(pass: Run['pass']) {
    const run = this.run!;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.card = null;
    this.run = { ...run, since: Date.now(), pass, at: -1, results: new Map(), slips: 0, waits: false, prev: undefined };
    this.advance();
  }

  // ------------------------------------------------------------ single positions (D3)

  /** In place of the day's plan: a new line or position whatever the limit, else the position answered longest ago. */
  learnNew(): { ok: true } | { ok: false; reason: string } {
    return this.next(true);
  }

  /** The position answered longest ago: practice ahead of its day. */
  private answeredLongestAgo(filter: PickOptions<OpeningCard>['filter']): Stored<OpeningCard> | null {
    const live = (this.o.db.listContent({ status: 'live', type: 'opening', limit: 100_000 }) as unknown as Stored<OpeningCard>[]).filter((x) => !filter || filter(x));
    return live
      .map((x) => ({ x, last: this.o.db.attemptsOf(x.id).at(-1)?.at ?? '' }))
      .sort((a, b) => a.last.localeCompare(b.last))
      .map((y) => y.x)
      .find((x) => !this.o.guard([x.body.fen])) ?? null;
  }

  /** The next line or position: what is due again first, then a new one. */
  next(anyway = false): { ok: true } | { ok: false; reason: string } {
    this.stopRun();
    this.sync();
    if (this.drill() === 'lines') return this.nextLine(anyway);
    // the traps, when they are what was chosen, can always be practised
    anyway ||= !!this.scope().traps;
    const picking = { ...this.picking(), ...(anyway ? { newLeft: Infinity } : {}) };
    const item = this.deck.pick(picking) ?? (anyway ? this.answeredLongestAgo(picking.filter) : null);
    if (!item) {
      this.card = null;
      const c = this.deck.counts(picking);
      const problem = c.ready
        ? picking.newLeft === 0 && this.deck.counts({ ...picking, newLeft: Infinity }).left > 0
          ? `That is today's ${this.o.newPerDay?.() ?? ''} new positions, and nothing is due again. More come tomorrow.`
          : 'Nothing is due today: each position comes back when it is time.'
        : this.scope().repertoire !== null
          ? 'No live cards in this choice yet: approve its lines under Game → Review content…, or practise everything.'
          : 'No opening cards yet. They are made from the repertoire lines you approve under Game → Review content…';
      this.view = this.idle(problem);
      this.o.onChange();
      return { ok: false, reason: problem };
    }
    this.card = item;
    this.missed = false;
    this.whyMissed = false;
    this.hinted = false;
    this.startedAt = Date.now();
    // a move never met is shown first only when the owner chose that: otherwise it is theirs to find
    const isNew = this.showsFirst() && !this.o.db.attemptsOf(item.id).length;
    const c = item.body;
    const rep = this.o.db.repertoire(c.repertoire);
    this.view = {
      status: isNew ? 'learn' : 'ask',
      drill: 'positions',
      id: item.id,
      since: this.startedAt,
      fen: c.fen,
      you: c.colour,
      line: c.line,
      startFen: c.startFen,
      repertoire: c.trap ? 'Traps' : rep?.name,
      chapter: c.chapters?.[0],
      book: c.book,
      strong: c.strong,
      punish: c.punish,
      // a trap's name would give the move away while the owner looks for it
      trap: c.trap ? { kind: c.trap.kind, name: isNew ? c.trap.name : undefined } : undefined,
      tries: this.view.tries,
      ...this.counts(),
      scopes: this.view.scopes,
      ...(isNew ? this.shown(c) : {}),
    };
    this.o.onChange();
    if (isNew) this.o.onEvent?.({ kind: 'opening_new', card: c });
    return { ok: true };
  }

  /** What is shown once the move is out: the move, its words, the replies the repertoire prepares after it. */
  private shown(c: OpeningCard): Partial<OpeningView> {
    const pos = mustPosition(c.fen);
    const info = describeMove(pos, uciToMove(pos, c.move.uci)!);
    const shares = this.o.replyShares?.(info.fenAfter) ?? null;
    return {
      move: { san: c.move.san, from: info.uci.slice(0, 2), to: info.uci.slice(2, 4) },
      why: c.why ? plainText(c.why) : undefined,
      idea: c.idea ? plainText(c.idea) : undefined,
      wordsBy: c.why || c.idea ? c.wordsBy : undefined,
      replies: c.replies.map((r) => ({ san: r.san, share: shares?.get(r.uci) })).sort((a, b) => (b.share ?? -1) - (a.share ?? -1)),
      after: info.fenAfter,
    };
  }

  /** A move on the drill's board. */
  move(from: string, to: string, promotion?: string) {
    const item = this.card;
    const v = this.view;
    if (!item || !['learn', 'ask', 'wrong'].includes(v.status)) return this.set({ tries: v.tries + 1 });
    const c = item.body;
    const pos = mustPosition(c.fen);
    const uci = `${from}${to}${promotion ? promotion[0] : ''}`;
    const legal = uciToMove(pos, uci);
    if (!legal) return this.set({ tries: v.tries + 1 });
    const san = describeMove(pos, legal).san;
    if (this.run) return this.runMove(uci, san);
    if (!isCardMove(c, uci)) {
      if (v.status === 'ask') {
        // a miss: the move, its why and the idea are shown; the owner plays it before going on
        this.missed = true;
        this.set({ status: 'wrong', played: san, tries: v.tries + 1, ...this.shown(c), trap: this.trapView(c) });
        this.o.onEvent?.({ kind: 'opening_miss', card: c, played: san });
        return;
      }
      return this.set({ tries: v.tries + 1 });
    }
    if (v.status === 'ask') {
      const rightBefore = this.o.db.attemptsOf(item.id).filter((a) => a.result === 'solved').length;
      if (asksWhy(c, rightBefore, this.o.whyEvery())) return this.set({ status: 'why', words: '', ...this.shown(c), why: undefined, idea: c.trap?.kind === 'avoid' ? undefined : this.shown(c).idea, trap: this.trapView(c) });
    }
    void this.finish();
  }

  /** The owner's own words for why the move is played (the why check). The written why is shown next. */
  why(text: string) {
    const item = this.card;
    if (!item || this.view.status !== 'why') return;
    const words = text.trim().slice(0, 400);
    // a trap to avoid asks what they hoped for: its idea is the answer; any other card, its why
    const c = item.body;
    if (c.trap?.kind === 'avoid') this.set({ words, why: c.idea ? plainText(c.idea) : undefined });
    else this.set({ words, why: c.why ? plainText(c.why) : undefined });
    if (words) this.o.onEvent?.({ kind: 'opening_why', card: item.body, words });
  }

  /** Whether the owner had the idea, by their own judgement against the written why. */
  whyKnown(known: boolean) {
    if (!this.card || this.view.status !== 'why') return;
    this.whyMissed = !known;
    void this.finish();
  }

  /** The card is done: logged, moved on its schedule (again after a miss, hard when the why was missed, good otherwise). */
  private async finish() {
    const item = this.card;
    if (!item) return;
    const grade: Grade = this.missed ? 'again' : this.whyMissed || this.hinted ? 'hard' : 'good';
    this.o.db.addAttempt({ contentId: item.id, result: this.missed ? 'shown' : 'solved', hints: this.hinted ? 1 : 0, misses: this.missed ? 1 : 0, ms: Date.now() - this.startedAt, again: false });
    await this.deck.grade(item.id, grade);
    this.o.db.logEvent('opening_card', { id: item.id, grade, why: this.view.status === 'why' ? !this.whyMissed : undefined });
    this.set({ status: 'right', ...this.shown(item.body), words: this.view.words, trap: this.trapView(item.body) });
  }

  /** A trap card's view once its move is out: avoided or sprung, and its name. */
  private trapView(c: OpeningCard): OpeningView['trap'] {
    return c.trap ? { kind: c.trap.kind, name: c.trap.name } : undefined;
  }

  close() {
    this.stopRun();
    this.card = null;
    this.view = this.idle();
    // made again: how far the lines go may have been changed meanwhile
    this.sync();
  }

  /** The card in hand, for the coach. */
  current(): OpeningCard | null {
    return this.card?.body ?? null;
  }
}
