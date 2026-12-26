// Building a repertoire from the book (features D10, D11; PLAN WP 8.12; CONTENT §7).
//
// The owner's outline says which opening they play; the book says the rest. "The book" is what
// masters have played: every move of a line, theirs and mine, must have been played in at least
// `minGames` games of the masters' database, so no line rests on a move nobody plays (D33: the moves
// come from games people played, checked by the engine, never from the model).
//
//   my move:          the outline's move where it names one (when it is book and sound), else the
//                     move the masters play most often there that the engine finds sound (V2's and
//                     V7's rules); no such move: the reply before it is not prepared, and the report
//                     says so (`unanswered`)
//   the opponent's:   the book's replies, most played first, until `bookRule` is met; the replies
//                     players at the owner's level make (until `levelRule` is met) when they are book
//                     too; and the outline's moves; each must be book
//   which positions:  best first, by how often a game reaches them in the masters' games (the
//                     outline's positions first, counted as reached at least `outlineReach`%), until
//                     the lines number `budget`; never past `depth` of my moves, never where the book
//                     has fewer than `minGames` games, and a position reached again by another move
//                     order is prepared once
//
// The second book (D124), when the outline asks for it (`deps.strong`): the games of strong Lichess
// players. A move the masters played in fewer than `minGames` games is grounded too when the strong
// players played it in at least `minGames`; at a position the masters played in fewer than `minGames`
// games, the replies are taken from the strong players' games. Asked only where the masters' games do
// not settle it, so a repertoire the masters' games cover asks nothing more.
//
// Pure: the book, the owner's level, the engine's verdicts and the pause are passed in, so the same
// answers give the same repertoire.

import { START_FEN, describeMove, mustPosition, positionKey, uciToMove, type Color } from './chess.ts';
import type { GateResult } from './content.ts';
import { chapterOf, type Outline } from './outline.ts';
import { gapWords, lineSteps, lineText, opponentSpots, type Coverage, type RepLine, type ReplySource } from './repertoire.ts';

/** How many of the replies at a position to prepare (shares in %, of the games counted there). */
export type PrepareRule = { minCovered: number; flagShare: number; floor: number };

export type PrepareRow = { uci: string; san: string; share: number };

/**
 * The replies to prepare, most played first: until `minCovered`% of the games are covered and no
 * reply left is common enough to name (`flagShare`%), and never one under `floor`%. The rest, with
 * the reason. The builder and gate V4 use the same rule, so a reply left out on purpose is not a gap.
 */
export function repliesToPrepare(rows: readonly PrepareRow[], rule: PrepareRule): { take: (PrepareRow & { pct: number })[]; left: (PrepareRow & { pct: number; why: 'floor' | 'enough' })[] } {
  const total = rows.reduce((a, r) => a + Math.max(0, r.share), 0);
  const ordered = [...rows].filter((r) => r.share > 0).sort((a, b) => b.share - a.share || a.uci.localeCompare(b.uci));
  const take: (PrepareRow & { pct: number })[] = [];
  const left: (PrepareRow & { pct: number; why: 'floor' | 'enough' })[] = [];
  let covered = 0;
  for (const r of ordered) {
    const pct = total > 0 ? (r.share * 100) / total : 0;
    if (pct < rule.floor) left.push({ ...r, pct, why: 'floor' });
    else if (covered >= rule.minCovered && pct < rule.flagShare) left.push({ ...r, pct, why: 'enough' });
    else {
      take.push({ ...r, pct });
      covered += pct;
    }
  }
  return { take, left };
}

/** The masters' games at a position: how many, and each move with its games. */
export type BookTable = { games: number; moves: { uci: string; san: string; games: number }[] };

export type BookBuildPlan = {
  colour: Color;
  startFen?: string;
  /** how many of my moves a line may have */
  depth: number;
  /** the most lines (a position that would take the repertoire past it is not prepared, nor any after it) */
  budget: number;
  /** the book rule: a move is book when the masters played it in at least this many games */
  minGames: number;
  bookRule: PrepareRule;
  levelRule: PrepareRule;
  outline?: Outline;
  /** an outline position counts as reached in at least this % of games (so a rare chapter still gets its lines) */
  outlineReach: number;
  /** positions asked for at a time (the answers are decided in a fixed order, so this does not change the result) */
  batch: number;
};

export type BookBuildDeps = {
  /** the masters' games at a position */
  book(fen: string): Promise<BookTable | null>;
  /** the second book (D124): the strong players' games at a position; absent, only the masters' games ground a move */
  strong?(fen: string): Promise<BookTable | null>;
  /**
   * what players at the owner's level reply. Asked at every position, however rarely the path to it is
   * played: another order of moves may reach it far more often (the position is prepared only once).
   */
  level(fen: string): Promise<ReplySource | null>;
  /** whether a move of mine passes V2's and V7's rules */
  sound(fen: string, uci: string, san: string): Promise<boolean>;
  /** whether the opponent's move is a mistake to punish */
  punish(fen: string, uci: string, san: string): Promise<boolean>;
  /** between batches: go on, or stop (the build is left unsaved) */
  wait?(): Promise<'go' | 'stop'>;
  progress?(p: { lines: number; prepared: number; waiting: number; budget: number }): void;
  /** the opening's name for a line, from the book of names */
  openingName?(fens: string[]): string | undefined;
};

/** A reply to prepare: its masters' games, and its strong players' games when those are what ground it (D124). */
export type Required = { uci: string; san: string; games: number; strong?: number; why: ('book' | 'strong' | 'level' | 'outline')[] };

/**
 * A reply the rules asked for that no line answers, and why: no move of mine after it is both book and
 * sound ('no-answer'), or the reply itself is not book though players at the owner's level play it
 * ('not-book'). `share`: its share of the masters' games there, in %; `levelShare`: of the games at the
 * owner's level, when they were counted.
 */
export type Unanswered = { uci: string; san: string; games: number; share: number; levelShare?: number; why: 'no-answer' | 'not-book' };

/** What the build learned at a position: kept with the repertoire, so gate V4 checks against the same answers. */
export type BuildPosition = {
  key: string;
  fen: string;
  /** % of the masters' games that reach it (the outline's floor applied; past the masters' games, the strong players' share) */
  reach: number;
  book: BookTable | null;
  /** the strong players' games (D124), where they were asked */
  strong?: BookTable | null;
  /** 'strong': the masters played it in too few games, so the replies were taken from the strong players' games */
  by?: 'strong';
  level?: ReplySource | null;
  /** an opponent's position that was prepared: the replies the rule asks for */
  required?: Required[];
  /** the replies asked for that no line answers (the report names them; `share` of the games the replies were taken from) */
  unanswered?: Unanswered[];
  /** a position of mine: the move played (`strong`: the strong players' games, when those ground it) */
  mine?: { uci: string; san: string; games: number; strong?: number };
};

export type BookBuildResult = {
  lines: RepLine[];
  positions: Map<string, BuildPosition>;
  /** the chapters in teaching order: how many lines, and the moves to the chapter's position (where it starts) */
  chapters: { name: string; index: number; auto: boolean; lines: number; moves: string[] }[];
  /** the reach of the first position the budget left out (null: the book ran out first) */
  cut: number | null;
  prepared: number;
  notes: string[];
  stopped: boolean;
};

const tenth = (x: number) => Math.round(x * 10) / 10;

type Node = {
  fen: string;
  key: string;
  moves: string[];
  /** the masters' games for each move */
  games: number[];
  /** the strong players' games, for the moves they ground (D124), by index */
  strong: Record<number, number>;
  reach: number;
  mine: number;
  punish: number[];
  outline: boolean;
  children: Node[];
};

export async function buildFromBook(plan: BookBuildPlan, deps: BookBuildDeps): Promise<BookBuildResult> {
  const startFen = plan.startFen ?? START_FEN;
  const outline = plan.outline;
  const notes = new Set<string>();
  const positions = new Map<string, BuildPosition>();
  const books = new Map<string, Promise<BookTable | null>>();
  const bookAt = (fen: string) => {
    const key = positionKey(fen);
    // a failed question to the book stops the build (it is not "the book ends here"): run it again and the answers kept replay
    if (!books.has(key)) books.set(key, deps.book(fen));
    return books.get(key)!;
  };
  const gamesOf = (t: BookTable | null | undefined, uci: string) => t?.moves.find((m) => m.uci === uci)?.games ?? 0;
  const onPath = (key: string) => !!outline?.onPath.has(key);
  // the second book (D124), asked once per position, and only where the masters' games do not settle it
  const strongs = new Map<string, Promise<BookTable | null>>();
  const strongAt = (fen: string): Promise<BookTable | null> => {
    if (!deps.strong) return Promise.resolve(null);
    const key = positionKey(fen);
    if (!strongs.has(key)) strongs.set(key, deps.strong(fen));
    return strongs.get(key)!;
  };
  const rule = deps.strong ? `the book rule is ${plan.minGames} of either` : `the book rule is ${plan.minGames}`;

  // my move in a position, once per position (a transposition gets the same move)
  type Mine = { uci: string; san: string; games: number; strong?: number };
  const mineCache = new Map<string, Promise<Mine | null>>();
  const chooseMine = (fen: string, at: string, reach: number) => {
    const key = positionKey(fen);
    if (!mineCache.has(key))
      mineCache.set(
        key,
        (async () => {
          const book = await bookAt(fen);
          let strong: BookTable | null | undefined;
          const pos = mustPosition(fen);
          const candidates: (Mine & { seed: boolean })[] = [];
          const seed = outline?.mine.get(key);
          if (seed) {
            const g = gamesOf(book, seed.uci);
            if (g < plan.minGames && deps.strong) strong = await strongAt(fen);
            const s = gamesOf(strong, seed.uci);
            if (g >= plan.minGames) candidates.push({ ...seed, games: g, seed: true });
            else if (s >= plan.minGames) candidates.push({ ...seed, games: g, strong: s, seed: true });
            else notes.add(`after ${at} the outline plays ${seed.san}, which is in ${g} of the masters' games${deps.strong ? ` and ${s} of the strong players'` : ''} (${rule}): the book's move is played instead`);
          }
          const byGames = (t: BookTable | null | undefined) => [...(t?.moves ?? [])].sort((a, b) => b.games - a.games || a.uci.localeCompare(b.uci));
          for (const m of byGames(book)) {
            if (m.games < plan.minGames || candidates.some((c) => c.uci === m.uci) || !uciToMove(pos, m.uci)) continue;
            candidates.push({ ...m, seed: false });
          }
          const tryAll = async (list: (Mine & { seed: boolean })[]) => {
            for (const c of list) {
              if (await deps.sound(fen, c.uci, c.san)) return c;
              if (c.seed) notes.add(`after ${at} the outline's ${c.san} does not pass the engine's check: the book's next move is played instead`);
            }
            return null;
          };
          let chosen = await tryAll(candidates);
          // no sound move the masters play enough: the strong players' moves (the second book)
          if (!chosen && deps.strong) {
            strong ??= await strongAt(fen);
            const more = byGames(strong)
              .filter((m) => m.games >= plan.minGames && !candidates.some((c) => c.uci === m.uci) && uciToMove(pos, m.uci))
              .map((m) => ({ uci: m.uci, san: m.san, games: gamesOf(book, m.uci), strong: m.games, seed: false }));
            chosen = await tryAll(more);
          }
          const tables = { book, ...(strong !== undefined ? { strong } : {}) };
          if (chosen) {
            const m: Mine = { uci: chosen.uci, san: chosen.san, games: chosen.games, ...(chosen.strong !== undefined ? { strong: chosen.strong } : {}) };
            positions.set(key, { key, fen, reach, ...tables, mine: m });
            return m;
          }
          positions.set(key, { key, fen, reach, ...tables });
          return null;
        })(),
      );
    return mineCache.get(key)!;
  };

  /** The opponent's position after my move from `fen` (my turn), or null when there is no book move of mine. */
  const afterMine = async (fen: string, base: Omit<Node, 'fen' | 'key' | 'children'>): Promise<Node | null> => {
    const pos = mustPosition(fen);
    if (pos.isEnd()) return null;
    const m = await chooseMine(fen, lineText(startFen, base.moves), base.reach);
    if (!m) return null;
    const info = describeMove(pos, uciToMove(pos, m.uci)!);
    const key = positionKey(info.fenAfter);
    const outlined = !!outline && (onPath(positionKey(fen)) || onPath(key));
    const node: Node = {
      fen: info.fenAfter,
      key,
      moves: [...base.moves, info.san],
      games: [...base.games, m.games],
      strong: m.strong !== undefined ? { ...base.strong, [base.moves.length]: m.strong } : base.strong,
      reach: outlined ? Math.max(base.reach, plan.outlineReach) : base.reach,
      mine: base.mine + 1,
      punish: base.punish,
      outline: outlined,
      children: [],
    };
    // ask the book about it now, while the engine works on the others: the answers wait for their turn
    // (asking early changes nothing that is decided, only when the explorer's paced calls are made)
    if (node.mine < plan.depth && !mustPosition(node.fen).isEnd()) {
      bookAt(node.fen).then(
        (b) => {
          if (b && b.games >= plan.minGames) levelAt(node).catch(() => {});
          else if (deps.strong)
            strongAt(node.fen).then(
              (s) => {
                if (s && s.games >= plan.minGames) levelAt(node).catch(() => {});
              },
              () => {},
            );
        },
        () => {},
      );
    }
    return node;
  };

  // what players at the owner's level reply, once per position
  const levels = new Map<string, Promise<ReplySource | null>>();
  const levelAt = (n: Node): Promise<ReplySource | null> => {
    // a failed question stops the build (it is not "nobody plays here"), like one to the book
    if (!levels.has(n.key)) levels.set(n.key, deps.level(n.fen));
    return levels.get(n.key)!;
  };

  const rootPos = mustPosition(startFen);
  const rootBase = { moves: [], games: [], strong: {}, reach: 100, mine: 0, punish: [], outline: true };
  const root: Node | null = rootPos.turn === plan.colour ? await afterMine(startFen, rootBase) : { ...rootBase, fen: startFen, key: positionKey(startFen), children: [] };
  if (!root) return { lines: [], positions, chapters: [], cut: null, prepared: 0, notes: [...notes, 'the book has no sound first move'], stopped: false };

  const prepared = new Set<string>();
  let lines = 1;
  let cut: number | null = null;
  let stopped = false;
  const heap: Node[] = [root];
  const order = (a: Node, b: Node) => Number(b.outline) - Number(a.outline) || b.reach - a.reach || a.moves.join(' ').localeCompare(b.moves.join(' '));

  /** `table`: the games the replies are taken from (the masters', or where they hardly played, the strong players'); null: not prepared */
  type Gathered = { book: BookTable | null; strong?: BookTable | null; table: BookTable | null; by?: 'strong'; level: ReplySource | null };
  const gather = async (n: Node): Promise<Gathered | null> => {
    if (n.mine >= plan.depth || prepared.has(n.key) || mustPosition(n.fen).isEnd()) return null;
    const book = await bookAt(n.fen);
    if (!book || book.games < plan.minGames) {
      if (!deps.strong) return { book, table: null, level: null };
      const strong = await strongAt(n.fen);
      if (!strong || strong.games < plan.minGames) return { book, strong, table: null, level: null };
      return { book, strong, table: strong, by: 'strong', level: await levelAt(n) };
    }
    const level = await levelAt(n);
    // a reply the rules ask for that the masters hardly play: the strong players' games may ground it
    let strong: BookTable | null | undefined;
    if (deps.strong) {
      const wanted = [...(level?.replies.length ? repliesToPrepare(level.replies, plan.levelRule).take : []), ...(outline?.forced.get(n.key) ?? [])];
      if (wanted.some((r) => gamesOf(book, r.uci) < plan.minGames)) strong = await strongAt(n.fen);
    }
    return { book, ...(strong !== undefined ? { strong } : {}), table: book, level };
  };

  while (heap.length && cut === null) {
    if (deps.wait && (await deps.wait()) === 'stop') {
      stopped = true;
      break;
    }
    heap.sort(order);
    const batch = heap.splice(0, Math.max(1, plan.batch));
    const data = await Promise.all(batch.map(gather));
    const accepted: { n: Node; required: Required[]; notBook: Unanswered[]; g: Gathered }[] = [];
    for (const [i, n] of batch.entries()) {
      const g = data[i];
      if (cut !== null || !g || prepared.has(n.key) || !g.table) continue;
      const book = g.book;
      const table = g.table;
      const required = new Map<string, Required>();
      // book: the masters played it in `minGames` games, or (the second book) the strong players did
      const add = (uci: string, san: string, why: Required['why'][number]) => {
        const games = gamesOf(book, uci);
        const strong = games < plan.minGames ? gamesOf(g.strong, uci) : 0;
        if (games < plan.minGames && strong < plan.minGames) return false;
        const r = required.get(uci) ?? { uci, san, games, ...(games < plan.minGames ? { strong } : {}), why: [] };
        if (!r.why.includes(why)) r.why.push(why);
        required.set(uci, r);
        return true;
      };
      for (const r of repliesToPrepare(table.moves.map((m) => ({ uci: m.uci, san: m.san, share: m.games })), plan.bookRule).take) add(r.uci, r.san, g.by === 'strong' ? 'strong' : 'book');
      // what players at the owner's level play that the masters do not: never prepared (the book rule), but named
      const notBook: Unanswered[] = [];
      if (g.level?.replies.length)
        for (const r of repliesToPrepare(g.level.replies, plan.levelRule).take)
          if (!add(r.uci, r.san, 'level')) notBook.push({ uci: r.uci, san: r.san, games: gamesOf(book, r.uci), share: tenth((gamesOf(table, r.uci) * 100) / table.games), levelShare: tenth(r.pct), why: 'not-book' });
      for (const f of outline?.forced.get(n.key) ?? []) {
        if (!add(f.uci, f.san, 'outline')) notes.add(`after ${lineText(startFen, n.moves)} the outline's ${f.san} is in ${gamesOf(book, f.uci)} of the masters' games${deps.strong ? ` and ${gamesOf(g.strong, f.uci)} of the strong players'` : ''} (${rule}): not prepared`);
      }
      const list = [...required.values()].sort((a, b) => gamesOf(table, b.uci) - gamesOf(table, a.uci) || b.games - a.games || a.uci.localeCompare(b.uci));
      if (!list.length) continue;
      if (!n.outline && lines + list.length - 1 > plan.budget) {
        cut = n.reach;
        continue;
      }
      prepared.add(n.key);
      lines += list.length - 1;
      accepted.push({ n, required: list, notBook, g });
    }
    // the replies' answers, side by side
    await Promise.all(
      accepted.map(async ({ n, required, notBook, g }) => {
        const pos = mustPosition(n.fen);
        const kids = await Promise.all(
          required.map(async (r) => {
            const move = uciToMove(pos, r.uci);
            if (!move) return null;
            const info = describeMove(pos, move);
            const punish = await deps.punish(n.fen, r.uci, info.san).catch(() => false);
            // how often a game goes this way: its share of the games the replies were taken from, or, for a
            // reply only the second book grounds, of the strong players' games
            const t = g.table!;
            const share = gamesOf(t, r.uci) >= plan.minGames || r.strong === undefined || !g.strong?.games ? gamesOf(t, r.uci) / t.games : r.strong / g.strong.games;
            const child = await afterMine(info.fenAfter, {
              moves: [...n.moves, info.san],
              games: [...n.games, r.games],
              strong: r.strong !== undefined ? { ...n.strong, [n.moves.length]: r.strong } : n.strong,
              reach: n.reach * share,
              mine: n.mine,
              punish: punish ? [...n.punish, n.moves.length] : n.punish,
              outline: false,
            });
            if (!child) notes.add(`after ${lineText(startFen, [...n.moves, info.san])} the book has no sound move with ${plan.minGames} games or more${deps.strong ? ' (the masters\' or the strong players\')' : ''}: ${info.san} is not prepared`);
            return child ? { r, child } : null;
          }),
        );
        const kept = kids.filter((k): k is { r: Required; child: Node } => !!k);
        n.children = kept.map((k) => k.child);
        lines += Math.max(kept.length, 1) - required.length;
        // a reply with no answer is no longer asked for, but it is not forgotten: V4 names it
        const answered = new Set(kept.map((k) => k.r.uci));
        const all = g.level?.replies.reduce((a, x) => a + Math.max(0, x.share), 0) ?? 0;
        const unanswered = [
          ...required
            .filter((r) => !answered.has(r.uci))
            .map((r): Unanswered => {
              const at = g.level?.replies.find((x) => x.uci === r.uci);
              return { uci: r.uci, san: r.san, games: r.games, share: tenth((gamesOf(g.table, r.uci) * 100) / g.table!.games), ...(all > 0 ? { levelShare: tenth(((at?.share ?? 0) * 100) / all) } : {}), why: 'no-answer' };
            }),
          ...notBook,
        ];
        positions.set(n.key, {
          key: n.key,
          fen: n.fen,
          reach: n.reach,
          book: g.book,
          ...(g.strong !== undefined ? { strong: g.strong } : {}),
          ...(g.by ? { by: g.by } : {}),
          level: g.level,
          required: kept.map((k) => k.r),
          ...(unanswered.length ? { unanswered } : {}),
        });
        heap.push(...n.children);
      }),
    );
    deps.progress?.({ lines, prepared: prepared.size, waiting: heap.length, budget: plan.budget });
  }

  // the lines: every root-to-leaf path, the most played replies first
  const out: RepLine[] = [];
  const walk = (n: Node) => {
    if (!n.children.length) {
      if (n.moves.length) out.push({ repertoire: 0, colour: plan.colour, startFen, moves: n.moves, book: n.games, ...(Object.keys(n.strong).length ? { strong: n.strong } : {}), punish: n.punish.length ? n.punish : undefined });
      return;
    }
    for (const c of n.children) walk(c);
  };
  walk(root);
  // each line's chapter
  const tally = new Map<string, { name: string; index: number; auto: boolean; lines: number; first: number; moves: string[] }>();
  out.forEach((line, i) => {
    const ch = outline ? chapterOf(line, outline, deps.openingName) : { name: lineText(startFen, line.moves, 1), index: 0, auto: true, ply: 1 };
    line.chapter = ch.name;
    const t = tally.get(ch.name) ?? { name: ch.name, index: ch.index, auto: ch.auto, lines: 0, first: i, moves: line.moves.slice(0, ch.ply) };
    t.lines++;
    tally.set(ch.name, t);
  });
  // the outline's chapters in its order; the others in the order the walk met them (the most played first)
  const chapters = [...tally.values()].sort((a, b) => a.index - b.index || a.first - b.first);
  const rank = new Map(chapters.map((c, i) => [c.name, i]));
  const sorted = out.map((l, i) => ({ l, i })).sort((a, b) => rank.get(a.l.chapter!)! - rank.get(b.l.chapter!)! || a.i - b.i);
  sorted.forEach((x, i) => (x.l.order = i));
  return {
    lines: sorted.map((x) => x.l),
    positions,
    chapters: chapters.map(({ name, index, auto, lines: n, moves }) => ({ name, index, auto, lines: n, moves })),
    cut,
    prepared: prepared.size,
    notes: [...notes],
    stopped,
  };
}

// ------------------------------------------------------------------ V4 for a repertoire built from the book

/** Does a line hold a move the masters hardly play (so the second book grounds it)? */
function lineMovesStrong(steps: ReturnType<typeof lineSteps>['steps'], stored: ReadonlyMap<string, BuildPosition>, minGames: number): boolean {
  return steps.some((s) => (stored.get(positionKey(s.fenBefore))?.book?.moves.find((m) => m.uci === s.uci)?.games ?? 0) < minGames);
}

/**
 * Gate V4 ("human reality") for a repertoire built from the book: every move of a line, mine and the
 * opponent's, was played in at least `minGames` of the masters' games (else the line fails, naming the
 * move: it is not book), and at every opponent's position within `depth`, the replies the rule asked
 * for are all answered by some line (else the line is flagged: a line is missing, not wrong). The
 * answers are the ones the build kept, so the gate and the builder agree.
 *
 * A reply the build could not answer is named too when it is common (`flagShare`% of the games), with
 * the reason: no move of mine after it is both book and sound (a gap: the lines through it are flagged),
 * or it is not book though players at the owner's level play it (named on the report, within
 * `levelDepth` of my moves; no line is at fault, so none is flagged).
 *
 * With the second book (`strong`, D124) a move the masters hardly play is book when the strong
 * players played it in `minGames` games, and where the replies were taken from the strong players'
 * games, the coverage is of theirs.
 */
export function gateV4Book(lines: readonly RepLine[], counts: readonly boolean[], stored: ReadonlyMap<string, BuildPosition>, o: { minGames: number; depth: number; flagShare: number; levelDepth: number; strong?: boolean }): { gates: GateResult[]; coverage: Coverage[] } {
  const spots = opponentSpots(lines, counts, o.depth);
  const within = new Set(opponentSpots(lines, counts, o.levelDepth).keys());
  const coverage = new Map<string, Coverage | null>();
  const gamesOf = (t: BookTable | null | undefined, uci: string) => t?.moves.find((m) => m.uci === uci)?.games ?? 0;
  for (const spot of spots.values()) {
    const at = stored.get(spot.key);
    const table = at?.by === 'strong' ? at.strong : at?.book;
    if (!at?.required || !table) {
      coverage.set(spot.key, null);
      continue;
    }
    const source = at.by === 'strong' ? 'strong' : 'book';
    const total = table.games || 1;
    const missing: Coverage['missing'] = at.required.filter((r) => !spot.covered.has(r.uci)).map((r) => ({ san: r.san, share: Math.round((gamesOf(table, r.uci) * 1000) / total) / 10 }));
    for (const u of at.unanswered ?? []) {
      if (spot.covered.has(u.uci)) continue;
      const level = within.has(spot.key) ? (u.levelShare ?? 0) : 0;
      const inBook = u.why === 'no-answer' ? u.share : 0;
      if (Math.max(level, inBook) < o.flagShare) continue;
      // reached again by another order of moves, and answered there
      const move = uciToMove(mustPosition(spot.fen), u.uci);
      if (move && stored.get(positionKey(describeMove(mustPosition(spot.fen), move).fenAfter))?.mine) continue;
      missing.push({ san: u.san, share: Math.max(level, inBook), of: level > inBook ? 'level' : source, why: u.why });
    }
    const covered = table.moves.filter((m) => spot.covered.has(m.uci)).reduce((a, m) => a + m.games, 0);
    coverage.set(spot.key, { at: spot.at, fen: spot.fen, source, games: table.games, covered: Math.round((covered * 1000) / total) / 10, missing, ok: missing.length === 0 });
  }
  const gates = lines.map((line, li): GateResult => {
    if (!counts[li]) return { gate: 'V4', result: 'n/a' };
    const { steps } = lineSteps(line);
    for (const s of steps) {
      const here = stored.get(positionKey(s.fenBefore));
      const book = here?.book;
      if (!book && !(o.strong && here?.strong)) return { gate: 'V4', result: 'n/a', detail: `not checked: the masters' games after ${lineText(line.startFen, line.moves, s.index)} are not known` };
      const games = gamesOf(book, s.uci);
      if (games >= o.minGames) continue;
      const strong = o.strong ? gamesOf(here?.strong, s.uci) : 0;
      if (strong >= o.minGames) continue;
      const name = lineText(line.startFen, line.moves, s.index + 1).split(' ').at(-1);
      const theirs = o.strong ? (here?.strong ? ` and the strong players in ${strong}` : "; the strong players' games there are not known") : '';
      return { gate: 'V4', result: 'fail', detail: `${name} is not book: the masters played it in ${games} ${games === 1 ? 'game' : 'games'}${theirs} (the book rule is ${o.minGames})`, at: s.index };
    }
    const gaps: string[] = [];
    for (const spot of spots.values()) {
      if (!spot.lines.includes(li)) continue;
      const c = coverage.get(spot.key);
      if (!c) return { gate: 'V4', result: 'n/a', detail: `not checked: the replies to prepare after ${spot.at} are not known` };
      const at = c.missing.filter((m) => m.why !== 'not-book');
      if (at.length) gaps.push(`after ${c.at}: not answered: ${at.map((m) => `${m.san} (${gapWords(m, c.source)})`).join(', ')}`);
    }
    return gaps.length ? { gate: 'V4', result: 'flag', detail: gaps.join(' · ') } : { gate: 'V4', result: 'pass', detail: o.strong && lineMovesStrong(steps, stored, o.minGames) ? "every move is book (some by the strong players' games)" : 'every move is book' };
  });
  return { gates, coverage: [...coverage.values()].filter((c): c is Coverage => !!c) };
}
