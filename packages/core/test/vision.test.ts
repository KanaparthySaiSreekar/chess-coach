import { describe, expect, it } from 'vitest';
import { ALL_SQUARES, VISION_DRILLS, answersTwoByTwo, isVisionDrill, knightHops, nameChoices, nextSquare, squareColour, twoByTwo, unguarded, visionHistory } from '../src/index.ts';

/** A source of chance that gives these numbers, over and over. */
const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length]!;
};

describe('board vision (I5, F7)', () => {
  it('knows the colours of the squares', () => {
    expect(squareColour('a1')).toBe('dark');
    expect(squareColour('h1')).toBe('light');
    expect(squareColour('d1')).toBe('light');
    expect(squareColour('e8')).toBe('light');
    expect(ALL_SQUARES.filter((s) => squareColour(s) === 'light')).toHaveLength(32);
  });

  it('asks about a square, never the same one twice running', () => {
    expect(nextSquare(() => 0)).toBe('a1');
    expect(nextSquare(() => 0, 'a1')).toBe('b1');
    expect(nextSquare(() => 0.9999)).toBe('h8');
  });

  it('offers four different names, the right one among them', () => {
    for (const square of ['a1', 'e4', 'h8', 'd5']) {
      const names = nameChoices(square, seq(0.1, 0.7, 0.4, 0.9, 0.3));
      expect(new Set(names).size).toBe(4);
      expect(names).toContain(square);
      for (const n of names) expect(ALL_SQUARES).toContain(n);
    }
    // the same square seen from the other side is one of the wrong ones
    expect(nameChoices('b2', seq(0.2, 0.6))).toContain('g7');
  });

  it('knows where a knight can jump', () => {
    expect(knightHops('a1')).toEqual(['b3', 'c2']);
    expect(knightHops('e4')).toEqual(['c3', 'c5', 'd2', 'd6', 'f2', 'f6', 'g3', 'g5']);
  });

  it('finds the unguarded pieces, leaving out pawns and the king', () => {
    // black: the rook on a8 and the knight on b8 protect nothing of each other's, the queen protects the bishop on c8
    const fen = 'rnbqk3/8/8/8/8/8/8/4K3 w - - 0 1';
    // a8 is protected by nothing, b8 by the rook, c8 by the queen, d8 by the king
    expect(unguarded(fen, 'black')).toEqual(['a8']);
    expect(unguarded('4k3/p7/8/8/3q4/8/8/4K3 w - - 0 1', 'black')).toEqual(['d4']);
    expect(unguarded('not a position', 'white')).toEqual([]);
  });

  it('two by two: two moves to picture and any mate as the answer', () => {
    // 1.Ra7 (any king move) 2.Rb8# with two rooks
    const item = twoByTwo('6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1', ['Ra7', 'Kf8', 'Rb8#']);
    expect(item).toMatchObject({ you: 'white', line: ['Ra7', 'Kf8'], mate: 'Rb8#' });
    expect(item!.fens).toHaveLength(4);
    expect(answersTwoByTwo(item!, 'b1', 'b8')).toEqual({ ok: true, san: 'Rb8#' });
    // another mate counts, a move that is no mate does not, and neither does one that is not legal there
    expect(answersTwoByTwo(item!, 'a7', 'a8')).toMatchObject({ ok: false, san: 'Ra8+' });
    expect(answersTwoByTwo(item!, 'g1', 'g8')).toEqual({ ok: false });
    // not a mate in two, or a line that is not legal: no item
    expect(twoByTwo('6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1', ['Ra7', 'Kf8', 'Rb7'])).toBeNull();
    expect(twoByTwo('6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1', ['Ra7', 'Kf8'])).toBeNull();
    expect(twoByTwo('6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1', ['Ra7', 'Kh4', 'Rb8#'])).toBeNull();
  });

  it('keeps the best round (most right, then the quickest) and the last', () => {
    const at = '2026-12-22T10:00:00.000Z';
    const h = visionHistory([
      { drill: 'find', right: 18, asked: 20, ms: 40_000, at },
      { drill: 'find', right: 19, asked: 20, ms: 60_000, at },
      { drill: 'find', right: 19, asked: 20, ms: 50_000, at },
      { drill: 'find', right: 10, asked: 20, ms: 30_000, at },
      { drill: 'knight', right: 0, asked: 0, ms: 0, at },
    ]);
    expect(h.find((x) => x.drill === 'find')).toEqual({ drill: 'find', rounds: 4, best: { right: 19, asked: 20, ms: 50_000 }, last: { right: 10, asked: 20, ms: 30_000 } });
    expect(h.find((x) => x.drill === 'knight')).toEqual({ drill: 'knight', rounds: 0, best: undefined, last: undefined });
    expect(h).toHaveLength(VISION_DRILLS.length);
    expect(isVisionDrill('twobytwo')).toBe(true);
    expect(isVisionDrill('chess')).toBe(false);
  });
});
