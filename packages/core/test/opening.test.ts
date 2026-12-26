import { describe, expect, it } from 'vitest';
import { START_FEN, asksWhy, drillLines, gateV1Opening, isCardMove, lineSteps, openingCardKey, openingCards, pickLine, positionKey, repertoireLines, type DrillLineState, type RepLine } from '../src/index.ts';

// PLAN WP 8.8: one card per position of mine in the live lines (a transposition is learned once).
const lines = (pgn: string): RepLine[] => repertoireLines(pgn, 'white').lines.map((l) => ({ ...l, repertoire: 3 }));
const keyAfter = (line: RepLine, plies: number) => positionKey(lineSteps(line).steps[plies]!.fenBefore);

describe('opening drill cards (D3, D4; WP 8.8)', () => {
  it('one card per position of mine, the replies gathered from every line, the words where they belong, down to the depth', () => {
    const ls = lines('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. Ng5) 4. c3 *\n\n1. e4 e5 2. Nf3 d6 3. d4 *');
    const words = new Map([[keyAfter(ls[0]!, 2), { uci: 'g1f3', why: '{m:Nf3} develops your knight.', idea: 'Their move {m:e5} puts a pawn in the centre.' }]]);
    const cards = openingCards(3, ls, words, 9);
    expect(cards.map((c) => c.move.san)).toEqual(['e4', 'Nf3', 'Bc4', 'c3', 'Ng5', 'd4']);
    const nf3 = cards[1]!;
    expect(nf3.replies.map((r) => r.san)).toEqual(['Nc6', 'd6']); // two lines, one position
    expect(nf3.why).toBe('{m:Nf3} develops your knight.');
    expect(nf3.line).toEqual(['e4', 'e5']);
    expect(cards[2]!.replies.map((r) => r.san)).toEqual(['Bc5', 'Nf6']);
    expect(cards[0]!.fen).toBe(START_FEN);
    expect(openingCardKey(nf3)).toBe(`opening:3|${nf3.key}`);
    // words written for another move are not used
    expect(openingCards(3, ls, new Map([[keyAfter(ls[0]!, 2), { uci: 'b1c3', why: 'x' }]]), 9)[1]!.why).toBeUndefined();
    // the owner's depth: two moves of mine
    expect(openingCards(3, ls, new Map(), 2).map((c) => c.move.san)).toEqual(['e4', 'Nf3']);
  });

  it('two move orders to one position make one card', () => {
    const cards = openingCards(1, lines('1. e4 e5 2. Nf3 d6 3. d4 *\n\n1. e4 d6 2. Nf3 e5 3. d4 *'), new Map(), 9);
    expect(cards.filter((c) => c.move.san === 'd4')).toHaveLength(1);
    expect(cards.map((c) => c.move.san)).toEqual(['e4', 'Nf3', 'd4', 'Nf3']); // 2.Nf3 after 1...e5 and after 1...d6: two positions; 3.d4: one
  });

  it('a mistake to punish is marked on the card that punishes it', () => {
    const [line] = lines('1. e4 e5 2. Nf3 f6 3. Nxe5 *');
    const cards = openingCards(1, [{ ...line!, punish: [3] }], new Map(), 9);
    expect(cards.map((c) => [c.move.san, !!c.punish])).toEqual([
      ['e4', false],
      ['Nf3', false],
      ['Nxe5', true],
    ]);
  });

  it('whole lines (D14): cut at the depth, ending on a move of mine, one for each way to play, in teaching order', () => {
    const ls = lines('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 *\n\n1. e4 e5 2. Nf3 d6 *\n\n1. e4 c5 2. Nf3 *').map((l, i) => ({ ...l, order: [2, 1, 0][i], chapter: ['A', 'B', 'C'][i] }));
    const all = (depth: number) => drillLines(3, ls, depth).map((l) => [l.steps.map((s) => s.san).join(' '), l.chapters.join()]);
    // their last move is left off, and a line that another one starts with is part of that one
    expect(all(9)).toEqual([['e4 c5 Nf3', 'C'], ['e4 e5 Nf3 Nc6 Bc4', 'A']]);
    // two moves of mine: both 1...e5 lines are the same practice, taught under both chapters
    expect(all(2)).toEqual([['e4 c5 Nf3', 'C'], ['e4 e5 Nf3', 'B,A']]);
    // as Black the first step is the opponent's
    const black = drillLines(4, repertoireLines('1. e4 c5 2. Nf3 d6 *', 'black').lines.map((l) => ({ ...l, repertoire: 4 })), 9);
    expect(black[0]!.steps.map((s) => [s.san, s.mine])).toEqual([['e4', false], ['c5', true], ['Nf3', false], ['d6', true]]);
  });

  it('the next line: what is due, then a new one while the day has room, then the one played longest ago; the last one not twice running', () => {
    type L = { key: string; s: DrillLineState };
    const known: L = { key: 'known', s: { due: 0, fresh: 0, last: '2026-12-01' } };
    const old: L = { key: 'old', s: { due: 0, fresh: 0, last: '2026-11-01' } };
    const due: L = { key: 'due', s: { due: 2, fresh: 0, last: '2026-11-20' } };
    const fresh: L = { key: 'fresh', s: { due: 0, fresh: 3 } };
    const pick = (ls: L[], o: Partial<Parameters<typeof pickLine>[2]> = {}) => {
      const r = pickLine(ls, (l) => l.s, { newLeft: 5, ...o });
      return r && `${r.line.key}:${r.why}`;
    };
    expect(pick([known, fresh, due])).toBe('due:due');
    expect(pick([known, fresh, due], { learnNew: true })).toBe('fresh:new');
    expect(pick([known, fresh])).toBe('fresh:new');
    expect(pick([known, old, fresh], { newLeft: 0 })).toBe('old:again');
    expect(pick([known, old, fresh], { newLeft: 0, learnNew: true })).toBe('fresh:new');
    expect(pick([known, old], { not: 'old' })).toBe('known:again');
    expect(pick([old], { not: 'old' })).toBe('old:again');
    expect(pick([fresh], { newLeft: 0 })).toBeNull();
    expect(pick([])).toBeNull();
  });

  it('checks the move by what it is, however it was entered; asks why on a schedule, never without a written why', () => {
    const [card] = openingCards(1, lines('1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. O-O *'), new Map(), 9).slice(-1);
    expect(card!.move.san).toBe('O-O');
    expect(isCardMove(card!, 'e1g1')).toBe(true);
    expect(isCardMove(card!, 'e1h1')).toBe(true);
    expect(isCardMove(card!, 'O-O')).toBe(true);
    expect(isCardMove(card!, 'd2d3')).toBe(false);
    expect(gateV1Opening(card!)).toEqual({ gate: 'V1', result: 'pass' });
    expect(gateV1Opening({ ...card!, move: { uci: 'e1c1', san: 'O-O-O' } }).result).toBe('fail');
    const withWhy = { ...card!, why: 'x' };
    expect([0, 1, 2, 3, 4, 5].map((n) => asksWhy(withWhy, n, 3))).toEqual([false, false, true, false, false, true]);
    expect(asksWhy(card!, 2, 3)).toBe(false);
    expect(asksWhy(withWhy, 2, 0)).toBe(false);
  });
});
