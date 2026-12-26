// The board-vision drills (features I5, F7; PLAN WP 9.5). The server makes a round's positions and keeps
// the results; the page asks the questions and counts, because the answers are the rules of the board
// (core/vision.ts), and a timed drill should not wait for a message to travel. Positions come from the
// Lichess puzzle database: real games, and for "two by two" a mate in two that is known to be one.

import { VISION_DRILLS, parsePosition, positionsOf, twoByTwo, unguarded, visionHistory, type VisionDrill, type VisionItem, type VisionResult, type VisionView } from '@chess-coach/core';
import type { PuzzleDb } from './datasets/puzzle-db.ts';
import type { Db } from './db.ts';
import { puzzleFromDb } from './puzzles.ts';

/** Pieces to find in one position: fewer is no drill, more is a hunt. */
const FIND: [number, number] = [1, 4];

export class VisionService {
  private round: VisionView['round'];
  private problem: string | undefined;
  private rounds = 0;
  private readonly o: {
    db: Db;
    puzzleDb: () => PuzzleDb | null;
    level: () => number;
    guard: (fens: string[]) => string | null;
    onChange: () => void;
    random?: () => number;
  };

  constructor(o: VisionService['o']) {
    this.o = o;
  }

  view(): VisionView {
    const results = this.o.db
      .recentEvents('vision', 500)
      .reverse()
      .map((e) => ({ ...(JSON.parse(e.data) as Omit<VisionResult, 'at'>), at: e.at }));
    return { history: visionHistory(results), level: this.o.level(), round: this.round, problem: this.problem };
  }

  start(drill: VisionDrill) {
    const def = VISION_DRILLS.find((d) => d.id === drill);
    if (!def) return;
    this.problem = undefined;
    const id = ++this.rounds;
    if (drill !== 'unguarded' && drill !== 'twobytwo') this.round = { drill, id };
    else {
      const items = this.items(drill, def.length);
      this.round = items.length ? { drill, id, items } : undefined;
      if (!items.length) this.problem = 'The positions for this drill come from the Lichess puzzle database, which is not installed. Install it once with: npm run content:install -- puzzles';
    }
    this.o.onChange();
  }

  /** The page's count of a round: kept once, and only for the round it was given. */
  done(id: number, right: number, asked: number, ms: number) {
    const r = this.round;
    const def = r && VISION_DRILLS.find((d) => d.id === r.drill);
    if (!r || !def || r.id !== id) return;
    const whole = [right, asked, ms].every((n) => Number.isInteger(n) && n >= 0);
    this.round = undefined;
    if (whole && asked > 0 && asked <= def.length && right <= asked) this.o.db.logEvent('vision', { drill: r.drill, right, asked, ms });
    this.o.onChange();
  }

  close() {
    this.round = undefined;
    this.problem = undefined;
    this.o.onChange();
  }

  private items(drill: 'unguarded' | 'twobytwo', count: number): VisionItem[] {
    const db = this.o.puzzleDb();
    if (!db) return [];
    const rand = this.o.random ?? Math.random;
    const rating = drill === 'twobytwo' ? Math.max(800, this.o.level()) : Math.max(600, this.o.level());
    const pool = db.near({ theme: drill === 'twobytwo' ? 'mateIn2' : 'middlegame', rating, count: 300, minPopularity: 80 });
    const out: VisionItem[] = [];
    while (pool.length && out.length < count) {
      const [p] = pool.splice(Math.min(pool.length - 1, Math.floor(rand() * pool.length)), 1);
      const puzzle = puzzleFromDb(p!);
      const start = puzzle?.setup ? positionsOf(puzzle.fen, [puzzle.setup]) : null;
      if (!puzzle || !start?.ok) continue;
      const fen = start.fens[1]!;
      const you = parsePosition(fen)!.turn;
      const item = drill === 'twobytwo' ? twoByTwo(fen, puzzle.solution) : { fen, you };
      if (!item) continue;
      if (drill === 'unguarded') {
        const n = unguarded(fen, you === 'white' ? 'black' : 'white').length;
        if (n < FIND[0] || n > FIND[1]) continue;
      }
      // fair play: a position of a game still being played is passed over
      if (this.o.guard([fen, ...(item.fens ?? [])])) continue;
      out.push(item);
    }
    return out;
  }
}
