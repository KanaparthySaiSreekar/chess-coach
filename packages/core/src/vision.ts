// Board vision (features I5, F7; PLAN WP 9.5): short drills for seeing the board. Coordinates (find a
// square by its name, name a square, light or dark), knight hops, unguarded pieces, and "two by two":
// read two moves, picture them, then play the third on a board that has not moved.
//
// Everything here is decided by the rules of the board, so nothing needs an engine: a question is
// made from a source of chance (seeded in tests) and its answer is worked out by code.

import { allPieces, attackersOf } from './attacks.ts';
import { anyToMove, describeMove, parsePosition, parseSquare, type Color } from './chess.ts';

export type VisionDrill = 'find' | 'name' | 'colour' | 'knight' | 'unguarded' | 'twobytwo';
export const VISION_DRILLS: readonly { id: VisionDrill; name: string; about: string; /** questions in a round */ length: number; /** the level it is offered from */ from?: number }[] = [
  { id: 'find', name: 'Find the square', about: 'A square is named: click it.', length: 20 },
  { id: 'name', name: 'Name the square', about: 'A square lights up: pick its name.', length: 20 },
  { id: 'colour', name: 'Light or dark?', about: 'A square is named, with no board to look at: is it light or dark?', length: 20 },
  { id: 'knight', name: 'Knight hops', about: 'Click every square the knight can jump to.', length: 8 },
  { id: 'unguarded', name: 'Unguarded pieces', about: 'Real positions: click every piece of theirs that nothing protects (pawns and the king do not count).', length: 8 },
  { id: 'twobytwo', name: 'Two by two', about: 'Read two moves, picture them, then play the mate. The board does not move.', length: 5, from: 800 },
];
export const isVisionDrill = (x: unknown): x is VisionDrill => VISION_DRILLS.some((d) => d.id === x);

const FILES = 'abcdefgh';
export const ALL_SQUARES: readonly string[] = Array.from({ length: 64 }, (_, i) => `${FILES[i % 8]}${Math.floor(i / 8) + 1}`);

/** a1 is dark. */
export function squareColour(square: string): 'light' | 'dark' {
  return (FILES.indexOf(square[0]!) + Number(square[1])) % 2 === 0 ? 'light' : 'dark';
}

const pickOf = <T>(xs: readonly T[], rand: () => number): T => xs[Math.min(xs.length - 1, Math.floor(rand() * xs.length))]!;

/** A square to ask about, never the one just asked. */
export function nextSquare(rand: () => number, last?: string): string {
  return pickOf(
    ALL_SQUARES.filter((s) => s !== last),
    rand,
  );
}

/** Four names to choose from for a square: its own, and three that are easy to mix up with it (its neighbours, and the same square seen from the other side). */
export function nameChoices(square: string, rand: () => number): string[] {
  const f = FILES.indexOf(square[0]!);
  const r = Number(square[1]) - 1;
  const near = ALL_SQUARES.filter((s) => {
    const df = Math.abs(FILES.indexOf(s[0]!) - f);
    const dr = Math.abs(Number(s[1]) - 1 - r);
    return s !== square && df <= 1 && dr <= 1;
  });
  const flipped = `${FILES[7 - f]}${8 - r}`;
  const out = [square, flipped];
  while (out.length < 4) {
    const s = pickOf(
      near.filter((x) => !out.includes(x)),
      rand,
    );
    out.push(s);
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rand() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Where a knight on this square can jump to. */
export function knightHops(square: string): string[] {
  const f = FILES.indexOf(square[0]!);
  const r = Number(square[1]) - 1;
  const out: string[] = [];
  for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]] as const) {
    if (f + df >= 0 && f + df < 8 && r + dr >= 0 && r + dr < 8) out.push(`${FILES[f + df]}${r + dr + 1}`);
  }
  return out.sort();
}

/** The pieces of one side (not its pawns or its king) that nothing of their own protects. */
export function unguarded(fen: string, side: Color): string[] {
  const pos = parsePosition(fen);
  if (!pos) return [];
  return allPieces(pos)
    .filter((p) => p.color === side && p.role !== 'king' && p.role !== 'pawn' && attackersOf(pos, parseSquare(p.square)!, side).length === 0)
    .map((p) => p.square)
    .sort();
}

/** A position for the drills. `line`: two by two's two moves to picture, and `mate` the one that ends it. */
export type VisionItem = { fen: string; you: Color; line?: string[]; mate?: string; fens?: string[] };

/** A two-by-two item from a mate in two: the solver's position, their first move and the reply to picture, the mate to play. Null when it does not fit. */
export function twoByTwo(fen: string, solution: readonly string[]): VisionItem | null {
  if (solution.length !== 3) return null;
  const fens = [fen];
  const sans: string[] = [];
  for (const [i, text] of solution.entries()) {
    const pos = parsePosition(fens[i]!);
    const move = pos ? anyToMove(pos, text) : null;
    if (!pos || !move) return null;
    const info = describeMove(pos, move);
    fens.push(info.fenAfter);
    sans.push(info.san);
  }
  if (!parsePosition(fens[3]!)!.isCheckmate()) return null;
  return { fen, you: parsePosition(fen)!.turn, line: sans.slice(0, 2), mate: sans[2], fens };
}

/** The owner's move in the pictured position: right when it is legal there and mates (any mate counts). */
export function answersTwoByTwo(item: VisionItem, from: string, to: string): { ok: boolean; san?: string } {
  const pos = item.fens?.[2] ? parsePosition(item.fens[2]) : null;
  if (!pos) return { ok: false };
  for (const suffix of ['', 'q', 'n']) {
    const move = anyToMove(pos, `${from}${to}${suffix}`);
    if (!move) continue;
    const info = describeMove(pos, move);
    if (info.mate) return { ok: true, san: info.san };
    if (!suffix) return { ok: false, san: info.san };
  }
  return { ok: false };
}

/** One finished round, as it is logged. */
export type VisionResult = { drill: VisionDrill; right: number; asked: number; ms: number; at: string };
export type VisionBest = { drill: VisionDrill; rounds: number; best?: { right: number; asked: number; ms: number }; last?: { right: number; asked: number; ms: number } };

/** The owner's rounds per drill: how many, the best (most right, then the quickest) and the last. */
export function visionHistory(results: readonly VisionResult[]): VisionBest[] {
  return VISION_DRILLS.map(({ id }) => {
    const mine = results.filter((r) => r.drill === id && r.asked > 0);
    const brief = (r: VisionResult) => ({ right: r.right, asked: r.asked, ms: r.ms });
    const best = [...mine].sort((a, b) => b.right / b.asked - a.right / a.asked || a.ms / a.asked - b.ms / b.asked)[0];
    return { drill: id, rounds: mine.length, best: best && brief(best), last: mine.length ? brief(mine.at(-1)!) : undefined };
  });
}
