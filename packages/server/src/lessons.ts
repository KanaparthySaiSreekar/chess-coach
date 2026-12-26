// The Lessons tab (features F1, F5; PLAN WP 9.1, 9.4, 9.6). The trainer runs a lesson: the example a
// move at a time, then problems on a puzzle player of its own (its hint ladder, its reasons, its
// schedule), then, for an ending, positions on the Endgames tab. A model game is walked a move at a
// time; at some moves the owner is asked for the move first. The content comes from lesson-pack.ts,
// already through its gates: nothing here says anything about a position that was not checked.

import {
  DRAW_BELOW,
  START_FEN,
  STEP_TITLE,
  anyToMove,
  describeMove,
  parsePosition,
  plainText,
  positionsOf,
  themeName,
  type BandView,
  type Color,
  type ContentItem,
  type ContentType,
  type Lesson,
  type LessonItem,
  type LessonSet,
  type LessonSource,
  type LessonView,
  type ModelGameItem,
  type Suggestion,
  type WorkedExample,
} from '@chess-coach/core';
import type { ContentService } from './content.ts';
import type { PuzzleDb } from './datasets/puzzle-db.ts';
import type { Db } from './db.ts';
import { EMPTY_BOARD, problemKey, type ProblemBody } from './lesson-pack.ts';
import { bandOf, puzzleFromDb, type DrillEvent, type PuzzleController } from './puzzles.ts';

type StoredLesson = ContentItem<LessonItem> & { id: number };
type StoredGame = ContentItem<ModelGameItem> & { id: number };
type Outcome = { ok: true } | { ok: false; reason: string };

/** What the lesson coach may see (COACH §6.6). */
export type LessonCoachState = {
  id: number;
  fen: string;
  you: Color;
  what: 'lesson' | 'game';
  title: string;
  about: string;
  step: string;
  phase: NonNullable<LessonView['phase']>;
  /** the owner is looking for a move: it is theirs to find */
  solving: boolean;
  /** the words on the page now: checked content */
  words?: string;
  task?: string;
  feedback?: string;
  /** the move that led to the board: the coach may name it */
  lastMove?: { san: string; baseFen: string };
  /** the moves that must not be named while the owner is looking */
  hidden: string[];
  /** the ideas a mixed set keeps hidden */
  hiddenIdeas: string[];
  hints: number;
  misses: number;
};

export type LessonEvent = { kind: 'lesson_done'; what: 'lesson' | 'game'; title: string; about: string; alone: number; total: number };

/** Misses in a model game before the game's move is shown. */
const GUESSES = 3;

export class LessonTrainer {
  view: LessonView;
  readonly player: PuzzleController;
  private lesson: StoredLesson | null = null;
  private game: StoredGame | null = null;
  private step = 0;
  /** the moves of the example or the game shown so far */
  private beat = 0;
  /** which problem of the set is on the board */
  private problem = 0;
  /** where a set over several themes starts, so the order gives nothing away */
  private offset = 0;
  private counted = new Set<number>();
  private tally = { alone: 0, total: 0, hints: 0, misses: 0 };
  private phase: NonNullable<LessonView['phase']> = 'watch';
  private note: LessonView['feedback'];
  private gameMisses = 0;
  private gameHints = 0;
  private guessed = new Set<number>();
  private since = 0;
  private startedAt = 0;
  private token = 0;
  private busy = false;
  private readonly o: {
    db: Db;
    content: Pick<ContentService, 'submit'>;
    puzzleDb: () => PuzzleDb | null;
    /** a puzzle player of the lessons' own: its events and its changes come here */
    player: (hooks: { onDrill: (e: DrillEvent) => void; onChange: () => void }) => PuzzleController;
    /** the owner's puzzle level */
    level: () => number;
    /** the band map, with what the evidence says and what to do next */
    curriculum: (lessons: Lesson[], done: Set<string>) => { bands: Pick<BandView, 'band' | 'name' | 'moveOn'>[]; suggestion: Suggestion | null };
    /** fair play: is one of these positions in a game still being played? The refusal in words, or null */
    guard: (fens: string[]) => string | null;
    /** ask for the move at the marked moments of a model game */
    guess: () => boolean;
    onChange: () => void;
    onEvent?: (e: LessonEvent) => void;
    random?: () => number;
    log?: (msg: string) => void;
  };

  constructor(o: LessonTrainer['o']) {
    this.o = o;
    this.player = o.player({
      onDrill: (e) => this.onPuzzle(e),
      onChange: () => {
        if (this.set() && this.phase !== 'missing' && !this.busy) this.show();
      },
    });
    this.view = this.idle();
  }

  // ------------------------------------------------------------ the path

  private live<T>(type: ContentType): (ContentItem<T> & { id: number })[] {
    return (this.o.db.listContent({ status: 'live', type, limit: 1000 }) as unknown as (ContentItem<T & { order: number }> & { id: number })[]).sort((a, b) => a.body.order - b.body.order);
  }

  /** The step each lesson was left at. */
  private progress(): Record<string, number> {
    try {
      return JSON.parse(this.o.db.loadSession('lessons') ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  }
  private keep(id: string, step: number | null) {
    const p = this.progress();
    if (step === null) delete p[id];
    else p[id] = step;
    this.o.db.saveSession('lessons', JSON.stringify(p));
  }

  /** The bands with their lessons, what to do next, and the model games. */
  private path(): Pick<LessonView, 'bands' | 'games' | 'suggestion' | 'ready'> {
    const lessons = this.live<LessonItem>('lesson');
    const answered = this.o.db.attempted('lesson');
    const done = new Set(lessons.filter((l) => answered.has(l.id)).map((l) => l.body.id));
    const progress = this.progress();
    const c = this.o.curriculum(
      lessons.map((l) => l.body),
      done,
    );
    const seen = this.o.db.attempted('model_game');
    return {
      ready: lessons.length,
      bands: c.bands
        .map((b) => ({
          ...b,
          lessons: lessons.filter((l) => l.body.band === b.band).map((l) => ({ id: l.id, key: l.body.id, title: l.body.title, about: l.body.about, done: done.has(l.body.id), started: (progress[l.body.id] ?? 0) > 0, suggested: c.suggestion?.lesson === l.body.id })),
        }))
        .filter((b) => b.lessons.length > 0),
      suggestion: c.suggestion && lessons.length ? { text: c.suggestion.text, id: lessons.find((l) => l.body.id === c.suggestion!.lesson)?.id } : undefined,
      games: this.live<ModelGameItem>('model_game').map((g) => ({ id: g.id, key: g.body.id, title: g.body.title, players: players(g.body), moves: Math.ceil(g.body.moves.length / 2), done: seen.has(g.id) })),
    };
  }

  private idle(): LessonView {
    return { status: 'idle', fen: EMPTY_BOARD, you: 'white', yourTurn: false, moves: [], shapes: [], steps: [], hints: 0, misses: 0, tries: 0, ...this.path() };
  }

  /** The path again: the tab was opened, a lesson passed its gates, a game was analysed, an ending was reached. */
  refresh() {
    this.view = { ...this.view, ...this.path() };
    if (this.lesson && this.phase === 'endgame') return this.show();
    this.o.onChange();
  }

  // ------------------------------------------------------------ a lesson

  private set(): LessonSet | null {
    const s = this.lesson?.body.steps[this.step];
    return s && s.kind !== 'worked_example' && s.kind !== 'endgame' ? s : null;
  }

  /** Open a lesson (where it was left, or from its start) or a model game. */
  async open(id: number, fromStart = false): Promise<Outcome> {
    const item = this.o.db.getContent(id) as unknown as StoredLesson | StoredGame | undefined;
    if (!item || item.status !== 'live' || (item.type !== 'lesson' && item.type !== 'model_game')) return { ok: false, reason: 'That lesson is not available.' };
    if (item.type === 'model_game') {
      const g = item as StoredGame;
      const stop = this.blocked(g.body.fen, g.body.moves);
      if (stop) return { ok: false, reason: stop };
      this.reset();
      this.game = g;
      this.show();
      return { ok: true };
    }
    const l = item as StoredLesson;
    const at = fromStart ? 0 : Math.min(this.progress()[l.body.id] ?? 0, l.body.steps.length - 1);
    const s = l.body.steps[at]!;
    const stop = s.kind === 'worked_example' ? this.blocked(s.fen, s.line) : null;
    if (stop) return { ok: false, reason: stop };
    this.reset();
    this.lesson = l;
    await this.go(at);
    return { ok: true };
  }

  /** Fair play: these boards come with words the engine checked, so a position of a game still being played is refused. */
  private blocked(fen: string, line: string[]): string | null {
    const r = positionsOf(fen, line);
    return r.ok ? this.o.guard(r.fens.filter((f) => f !== START_FEN)) : 'It cannot be put on the board.';
  }

  private reset() {
    this.token++;
    this.lesson = null;
    this.game = null;
    this.player.close();
    this.step = 0;
    this.beat = 0;
    this.problem = 0;
    this.counted.clear();
    this.tally = { alone: 0, total: 0, hints: 0, misses: 0 };
    this.phase = 'watch';
    this.note = undefined;
    this.gameMisses = 0;
    this.gameHints = 0;
    this.guessed.clear();
    this.busy = false;
    this.startedAt = this.since = Date.now();
  }

  /** Put it away; the lesson is kept where it was left. */
  close() {
    this.reset();
    this.view = this.idle();
    this.o.onChange();
  }

  stop() {
    this.player.stop();
  }

  private async go(step: number) {
    const l = this.lesson!;
    this.token++;
    this.step = step;
    this.beat = 0;
    this.problem = 0;
    this.note = undefined;
    this.busy = false;
    this.since = Date.now();
    if (step >= l.body.steps.length) return this.finishLesson();
    this.keep(l.body.id, step);
    const s = l.body.steps[step]!;
    if (s.kind === 'worked_example') {
      const stop = this.blocked(s.fen, s.line);
      this.phase = stop ? 'missing' : 'watch';
      if (stop) this.note = { tone: 'hint', text: stop };
      return this.show();
    }
    if (s.kind === 'endgame') {
      this.phase = 'endgame';
      return this.show();
    }
    this.offset = 'from' in s && s.from && 'themes' in s.from ? Math.floor((this.o.random ?? Math.random)() * s.from.themes.length) % s.from.themes.length : 0;
    await this.nextProblem();
  }

  /** Another step of the lesson, chosen on the page: nothing is locked. */
  async goTo(step: number) {
    if (!this.lesson || !Number.isInteger(step) || step < 0 || step >= this.lesson.body.steps.length) return;
    this.phase = 'watch';
    this.player.close();
    await this.go(step);
  }

  private setLength(s: LessonSet): number {
    if (s.problems?.length) return s.problems.length;
    return !s.from ? 0 : 'ids' in s.from ? s.from.ids.length : s.from.count;
  }

  /** Put the set's next problem on the board. */
  private async nextProblem() {
    const l = this.lesson!;
    const s = this.set()!;
    const token = ++this.token;
    this.note = undefined;
    this.since = Date.now();
    this.phase = 'solve';
    this.busy = true;
    this.show();
    let id: number | null = null;
    if (s.problems?.length) {
      const key = problemKey(l.body.id, this.step, this.problem);
      id = this.o.db.contentKeys('lesson_problem').find((k) => k.key === key)?.id ?? null;
    } else if (s.from) {
      id = await this.draw(s.from).catch((e: Error) => {
        this.o.log?.(`lesson: no puzzle could be drawn: ${e.message}`);
        return null;
      });
      if (token !== this.token) return;
    }
    this.busy = false;
    const how = s.kind !== 'mixed_set' && l.body.motif ? ({ kind: 'theme', theme: l.body.motif } as const) : ({ kind: 'mixed' } as const);
    const started = id === null ? null : this.player.playIn(how, id);
    if (started?.ok) return this.show();
    this.phase = 'missing';
    this.note = {
      tone: 'hint',
      text: started && !started.ok ? started.reason : s.from && !this.o.puzzleDb() ? 'These puzzles come from the Lichess puzzle database, which is not installed. Install it once with: npm run content:install -- puzzles' : 'No puzzle could be put up for this step just now.',
    };
    this.show();
  }

  /** A puzzle of the database for the set, through its gates before it is played: near the owner's level, inside the lesson's range. */
  private async draw(from: LessonSource): Promise<number | null> {
    const db = this.o.puzzleDb();
    if (!db) return null;
    const submit = async (p: NonNullable<ReturnType<PuzzleDb['get']>>): Promise<number | null> => {
      const puzzle = puzzleFromDb(p);
      if (!puzzle) return null;
      const item = await this.o.content.submit({ type: 'puzzle_db', status: 'draft', source: `puzzle:${p.id}`, licence: 'cc0', level: bandOf(p.rating), gates: [], body: puzzle });
      return item.status === 'live' ? item.id : null;
    };
    if ('ids' in from) {
      const p = db.get(from.ids[this.problem]!);
      return p ? submit(p) : null;
    }
    const [lo, hi] = from.rating;
    const rating = Math.max(lo, Math.min(hi, this.o.level() - DRAW_BELOW));
    const theme = from.themes[(this.problem + this.offset) % from.themes.length]!;
    const found = db.near({ theme, rating, count: 12, exclude: this.o.db.drawnPuzzleIds(), minPopularity: 80 }).filter((p) => p.rating >= lo - 50 && p.rating <= hi + 50);
    for (const p of found) {
      const id = await submit(p);
      if (id !== null) return id;
    }
    return null;
  }

  /** The puzzle player's news: the end of a problem, counted once. */
  private onPuzzle(e: DrillEvent) {
    if (e.kind !== 'done' || !this.lesson || this.phase !== 'solve') return;
    this.phase = e.how === 'solved' ? 'right' : 'shown';
    const d = this.player.drillState();
    if (!d || this.counted.has(d.id)) return;
    this.counted.add(d.id);
    this.tally.total++;
    if (e.clean) this.tally.alone++;
    this.tally.hints += d.hints;
    this.tally.misses += d.misses;
  }

  /** Go on: the next move of the example or the game, the next problem, the next step. */
  async next(): Promise<void> {
    if (this.busy) return;
    if (this.game) return this.gameNext();
    const l = this.lesson;
    if (!l || this.phase === 'finished' || this.phase === 'solve') return;
    const s = l.body.steps[this.step]!;
    if (this.phase === 'missing') return this.go(this.step + 1);
    if (s.kind === 'worked_example') {
      if (this.beat >= s.line.length) return this.go(this.step + 1);
      this.beat++;
      return this.show();
    }
    if (s.kind === 'endgame') return this.reached(s.topic, s.solve) ? this.go(this.step + 1) : undefined;
    if (this.problem + 1 >= this.setLength(s)) return this.go(this.step + 1);
    this.problem++;
    return this.nextProblem();
  }

  /** One move back in the example or the game. */
  back() {
    if (this.busy || this.beat <= 0 || this.phase === 'finished') return;
    if (!this.game && this.lesson?.body.steps[this.step]?.kind !== 'worked_example') return;
    this.beat--;
    this.note = undefined;
    this.phase = 'watch';
    this.show();
  }

  /** The owner's move: in a problem, or the guess in a model game. */
  move(from: string, to: string, promotion?: string) {
    if (this.phase !== 'solve' || this.busy) return this.show(true);
    if (this.game) return this.guessMove(from, to, promotion);
    if (!this.player.move(from, to, promotion).ok) this.show(true);
  }

  hint() {
    if (this.phase !== 'solve' || this.busy) return;
    if (this.game) this.gameHint();
    else this.player.hint();
  }

  answer() {
    if (this.phase !== 'solve' || this.busy) return;
    if (this.game) this.gameAnswer();
    else this.player.showAnswer();
  }

  /** The coach was asked for help while a move is looked for: it counts as a hint. */
  noteHelp() {
    if (this.phase !== 'solve') return;
    if (this.game) this.gameHints++;
    else this.player.noteHelp();
  }

  // ------------------------------------------------------------ a model game

  private gameNext() {
    const g = this.game!;
    if (this.phase === 'solve' || this.phase === 'finished') return;
    this.note = undefined;
    if (this.beat >= g.body.moves.length) return this.finishGame();
    if (this.o.guess() && g.body.guess.includes(this.beat) && !this.guessed.has(this.beat)) {
      this.phase = 'solve';
      this.gameMisses = 0;
      this.gameHints = 0;
      this.since = Date.now();
      return this.show();
    }
    this.beat++;
    this.show();
  }

  /** The game's next move, with the position it is played in. */
  private due() {
    const g = this.game!.body;
    const r = positionsOf(g.fen, g.moves.slice(0, this.beat + 1));
    if (!r.ok) throw new Error('a model game that is not legal');
    const pos = parsePosition(r.fens[this.beat]!)!;
    return { pos, info: describeMove(pos, anyToMove(pos, r.sans[this.beat]!)!) };
  }

  /** A guess is over: found, or shown. */
  private guessDone(alone: boolean, note: LessonView['feedback']) {
    this.tally.total++;
    if (alone) this.tally.alone++;
    this.tally.hints += this.gameHints;
    this.tally.misses += this.gameMisses;
    this.guessed.add(this.beat);
    this.beat++;
    this.phase = 'watch';
    this.note = note;
    this.show();
  }

  private guessMove(from: string, to: string, promotion?: string) {
    const { pos, info } = this.due();
    const mine = anyToMove(pos, `${from}${to}${promotion ? (promotion[0] === 'k' ? 'n' : promotion[0]) : ''}`);
    if (!mine) return this.show(true);
    const san = describeMove(pos, mine).san;
    if (san === info.san) return this.guessDone(!this.gameMisses && !this.gameHints, { tone: 'good', text: 'That is the move that was played.' });
    this.gameMisses++;
    if (this.gameMisses >= GUESSES) return this.gameAnswer();
    // another move may be good as well: only the game's own is asked for, and nothing else is judged
    this.note = { tone: 'wrong', text: `${san} is not what was played here. Look for another move.` };
    this.show(true);
  }

  private gameHint() {
    const { info } = this.due();
    this.gameHints++;
    if (this.gameHints > 1) return this.gameAnswer();
    this.note = { tone: 'hint', text: `It is a move of the ${info.role} on ${info.from}.` };
    this.show();
  }

  private gameAnswer() {
    this.guessDone(false, { tone: 'answer', text: 'This is the move that was played.' });
  }

  // ------------------------------------------------------------ the end

  private finishLesson() {
    const l = this.lesson!;
    this.keep(l.body.id, null);
    this.end(l.id, 'lesson', l.body);
  }
  private finishGame() {
    this.end(this.game!.id, 'game', this.game!.body);
  }
  private end(id: number, what: 'lesson' | 'game', { title, about }: { title: string; about: string }) {
    const t = this.tally;
    const again = this.o.db.attemptsOf(id).length > 0;
    // the board keeps the last position; the player's problem is put away behind it
    const last = { fen: this.view.fen, you: this.view.you, lastMove: this.view.lastMove };
    this.o.db.addAttempt({ contentId: id, result: 'solved', hints: t.hints, misses: t.misses, ms: Date.now() - this.startedAt, again });
    this.o.db.logEvent('lesson', { id, what, title, alone: t.alone, total: t.total, again });
    this.phase = 'finished';
    this.since = Date.now();
    this.view = { ...this.view, ...last, ...this.path() };
    this.show();
    this.o.onEvent?.({ kind: 'lesson_done', what, title, about, alone: t.alone, total: t.total });
  }

  private endgames(topic: string): { id: number; name: string; solved: boolean }[] {
    return this.live<{ topic: string; name: string }>('endgame')
      .filter((x) => x.body.topic === topic)
      .map((x) => ({ id: x.id, name: x.body.name, solved: this.o.db.attemptsOf(x.id).some((a) => a.result === 'solved') }));
  }
  private reached(topic: string, solve: number): boolean {
    const all = this.endgames(topic);
    return all.filter((x) => x.solved).length >= Math.min(solve, all.length);
  }

  // ------------------------------------------------------------ what is on the page

  /** The board now, with the words about it. */
  private board(): Pick<LessonView, 'fen' | 'you' | 'lastMove' | 'moves' | 'words'> & { last?: { san: string; baseFen: string } } {
    const s = this.lesson?.body.steps[this.step];
    const g = this.game?.body;
    const walk = g ? { fen: g.fen, line: g.moves, words: ['', ...g.words] } : s?.kind === 'worked_example' ? (s as WorkedExample) : null;
    if (walk) {
      const r = positionsOf(walk.fen, walk.line.slice(0, this.beat));
      if (!r.ok) return { fen: walk.fen, you: 'white', moves: [] };
      const first: Color = parsePosition(walk.fen)!.turn;
      const by = (i: number): Color => ((i % 2 === 0) === (first === 'white') ? 'white' : 'black');
      const words = walk.words[this.beat];
      return {
        fen: r.fens.at(-1)!,
        you: g ? by(g.guess[0] ?? 0) : first,
        lastMove: r.squares.at(-1),
        moves: r.sans.map((san, i) => ({ san, by: by(i) })),
        words: words ? plainText(words) : g && !this.beat ? g.about : undefined,
        last: this.beat ? { san: r.sans.at(-1)!, baseFen: r.fens.at(-2)! } : undefined,
      };
    }
    const p = this.player.view;
    if (this.set() && !this.busy && p.status !== 'idle') return { fen: p.fen, you: p.you, lastMove: p.lastMove, moves: p.moves.map((m) => ({ san: m.san, by: (m.by === 'you') === (p.you === 'white') ? 'white' : 'black' })) };
    return { fen: this.view.fen, you: this.view.you, lastMove: this.view.lastMove, moves: [] };
  }

  /** The problem's own words, when it was written for the lesson. */
  private ownProblem(): ProblemBody | undefined {
    const id = this.player.view.id;
    const item = id === undefined ? undefined : (this.o.db.getContent(id) as unknown as ContentItem<ProblemBody> | undefined);
    return item?.type === 'lesson_problem' ? item.body : undefined;
  }

  /** Put it on the page. `refused`: the board must put a piece back. */
  private show(refused = false) {
    const l = this.lesson?.body;
    const g = this.game?.body;
    if (!l && !g) return;
    const id = (this.lesson ?? this.game)!.id;
    const over = this.phase === 'finished';
    const s = l?.steps[this.step];
    const set = this.set();
    const b = this.board();
    const p = set && !this.busy && this.phase !== 'missing' && this.player.view.status !== 'idle' ? this.player.view : null;
    const own = p ? this.ownProblem() : undefined;
    const guessing = !!g && this.phase === 'solve';
    let feedback = this.busy ? undefined : (p?.feedback ?? this.note);
    // several moves carry the idea: another one may be playable too, so it is not called wrong
    if (own?.free && p?.feedback?.tone === 'wrong') feedback = { tone: 'wrong', text: 'A legal move, but not the kind this lesson is after. Look again.' };
    const endgames = s?.kind === 'endgame' ? this.endgames(s.topic) : undefined;
    this.view = {
      status: over ? 'over' : 'playing',
      ready: this.view.ready,
      bands: this.view.bands,
      games: this.view.games,
      suggestion: this.view.suggestion,
      kind: g ? 'game' : 'lesson',
      id,
      go: { id: p?.id ?? id, since: this.since },
      title: (l ?? g)!.title,
      about: (l ?? g)!.about,
      players: g ? players(g) : undefined,
      phase: this.phase,
      busy: this.busy || undefined,
      steps: l ? l.steps.map((x, i) => ({ title: STEP_TITLE[x.kind], state: over || i < this.step ? ('done' as const) : i === this.step ? ('now' as const) : ('next' as const) })) : [],
      step: this.step,
      at: g || s?.kind === 'worked_example' ? this.beat : set ? this.problem + 1 : undefined,
      total: g ? g.moves.length : s?.kind === 'worked_example' ? s.line.length : set ? this.setLength(set) : undefined,
      fen: b.fen,
      you: b.you,
      lastMove: b.lastMove,
      moves: b.moves,
      shapes: p?.shapes ?? [],
      yourTurn: this.phase === 'solve' && (guessing || !!p?.yourTurn),
      words: this.phase === 'watch' ? b.words : undefined,
      task: guessing ? `${b.you === 'white' ? 'White' : 'Black'} to move. What would you play?` : own?.ask ? plainText(own.ask) : p?.task,
      from: own ? undefined : p?.from,
      feedback,
      nextHint: guessing ? (this.gameHints ? 'answer' : 'nudge') : p?.nextHint,
      hints: guessing ? this.gameHints : (p?.hints ?? 0),
      misses: guessing ? this.gameMisses : (p?.misses ?? 0),
      tries: this.view.tries + (refused ? 1 : 0),
      themes: p?.themes?.map(themeName),
      endgames,
      solve: s?.kind === 'endgame' ? Math.min(s.solve, endgames!.length) : undefined,
      canGoOn: !this.busy && !over && (s?.kind === 'endgame' ? this.reached(s.topic, s.solve) : this.phase !== 'solve'),
      result: over ? { alone: this.tally.alone, total: this.tally.total } : undefined,
    };
    this.o.onChange();
  }

  /** The lesson as the coach may see it; null when nothing is open. */
  coachState(): LessonCoachState | null {
    const l = this.lesson?.body;
    const g = this.game?.body;
    const v = this.view;
    if ((!l && !g) || this.busy) return null;
    const solving = this.phase === 'solve';
    const set = this.set();
    const d = set ? this.player.drillState() : null;
    // a set still being put up, or an ending: there is no board of the lesson's to talk about
    if (set && !d) return null;
    const b = this.board();
    return {
      id: v.go!.id,
      fen: b.fen,
      you: b.you,
      what: g ? 'game' : 'lesson',
      title: (l ?? g)!.title,
      about: (l ?? g)!.about,
      step: g ? `a model game: ${players(g)}` : (v.steps[this.step]?.title ?? 'the end'),
      phase: this.phase,
      solving,
      words: v.words,
      task: solving ? v.task : undefined,
      feedback: v.feedback?.text,
      lastMove: b.last ?? (d?.lastMove ? { san: d.lastMove.san, baseFen: d.lastMove.fenBefore } : undefined),
      hidden: !solving ? [] : g ? [this.due().info.san] : [...d!.solution.filter((_, i) => i % 2 === 0), ...Object.values(d!.accepted).flat()],
      hiddenIdeas: solving && set?.kind === 'mixed_set' ? d!.themes : [],
      hints: v.hints,
      misses: v.misses,
    };
  }
}

const players = (g: { white: string; black: string; year: number }) => `${g.white} – ${g.black}, ${g.year}`;
