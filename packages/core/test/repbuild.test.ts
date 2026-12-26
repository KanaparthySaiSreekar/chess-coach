import { describe, expect, it } from 'vitest';
import {
  START_FEN,
  buildFromBook,
  gapWords,
  gateV4Book,
  lineText,
  playLine,
  positionKey,
  readOutline,
  repliesToPrepare,
  type BookBuildDeps,
  type BookBuildPlan,
  type BookTable,
  type Outline,
  type ReplySource,
} from '../src/index.ts';

// PLAN WP 8.12: a repertoire built from the book, with stand-ins for the masters' games, the owner's
// level and the engine. Every move must be book (25 games here); the outline's moves and replies come first.

const at = (moves: string) => {
  const r = playLine(START_FEN, moves ? moves.split(' ') : []);
  if (!r.ok) throw new Error(moves);
  return positionKey(r.fens.at(-1)!);
};
const t = (rows: [string, string, number][]): BookTable => {
  const moves = rows.map(([uci, san, games]) => ({ uci, san, games }));
  return { games: moves.reduce((a, m) => a + m.games, 0), moves };
};
const BOOK = new Map<string, BookTable>([
  [at(''), t([['g1f3', 'Nf3', 1000], ['e2e4', 'e4', 500]])],
  [at('Nf3'), t([['d7d5', 'd5', 600], ['g8f6', 'Nf6', 300], ['b7b5', 'b5', 30], ['c7c5', 'c5', 20]])],
  // the seed (b3) is played although the masters play d4 more often
  [at('Nf3 d5'), t([['d2d4', 'd4', 400], ['b2b3', 'b3', 100]])],
  [at('Nf3 Nf6'), t([['g2g3', 'g3', 200], ['c2c4', 'c4', 100]])],
  // 2...c5 is in 15 games: not book
  [at('Nf3 d5 b3'), t([['g8f6', 'Nf6', 50], ['c8g4', 'Bg4', 30], ['c7c5', 'c5', 15]])],
  [at('Nf3 Nf6 g3'), t([['g7g6', 'g6', 150], ['d7d5', 'd5', 50]])],
  [at('Nf3 b5'), t([['e2e4', 'e4', 25], ['g2g3', 'g3', 20]])],
  [at('Nf3 b5 e4'), t([['a7a6', 'a6', 25]])],
  [at('Nf3 b5 e4 a6'), t([['d2d4', 'd4', 25]])],
  [at('Nf3 d5 b3 Nf6'), t([['c1b2', 'Bb2', 40]])],
  [at('Nf3 d5 b3 Bg4'), t([['c1b2', 'Bb2', 30]])],
  [at('Nf3 Nf6 g3 g6'), t([['f1g2', 'Bg2', 150]])],
  [at('Nf3 Nf6 g3 d5'), t([['f1g2', 'Bg2', 50]])],
]);
// players at the owner's level: 1...e5 is common there but not book; 1...c5 is book-poor (20 games)
const LEVEL = new Map<string, ReplySource>([[at('Nf3'), { source: 'explorer', games: 5000, replies: [{ uci: 'e7e5', san: 'e5', share: 40, games: 2000 }, { uci: 'd7d5', san: 'd5', share: 30, games: 1500 }, { uci: 'c7c5', san: 'c5', share: 30, games: 1500 }] }]]);
const outline = (() => {
  const r = readOutline({ id: 'test', name: 'Test', colour: 'white', chapters: [{ moves: '1. Nf3 d5 2. b3' }, { moves: '1. Nf3 b5 2. e4' }] });
  if (!r.ok) throw new Error(r.problems.join('; '));
  return r.outline;
})();
const plan = (o: Partial<BookBuildPlan> = {}): BookBuildPlan => ({
  colour: 'white',
  depth: 3,
  budget: 100,
  minGames: 25,
  bookRule: { minCovered: 85, flagShare: 5, floor: 1 },
  levelRule: { minCovered: 85, flagShare: 5, floor: 3 },
  outline: outline as Outline,
  outlineReach: 2,
  batch: 4,
  ...o,
});
const deps = (asked: string[] = []): BookBuildDeps => ({
  book: async (fen) => (asked.push(fen), BOOK.get(positionKey(fen)) ?? null),
  level: async (fen) => LEVEL.get(positionKey(fen)) ?? null,
  sound: async () => true,
  // 2...Bg4 is a mistake to punish (in this stand-in)
  punish: async (_fen, _uci, san) => san === 'Bg4',
});
const texts = (r: Awaited<ReturnType<typeof buildFromBook>>) => r.lines.map((l) => lineText(l.startFen, l.moves));

describe('the replies to prepare (one rule for the builder and V4)', () => {
  it('most played first, until the coverage is reached and nothing left is common enough to name; never under the floor', () => {
    const r = repliesToPrepare([{ uci: 'a', san: 'A', share: 60 }, { uci: 'b', san: 'B', share: 30 }, { uci: 'c', san: 'C', share: 6 }, { uci: 'd', san: 'D', share: 3 }, { uci: 'e', san: 'E', share: 1 }], { minCovered: 85, flagShare: 5, floor: 2 });
    expect(r.take.map((x) => x.san)).toEqual(['A', 'B', 'C']);
    expect(r.left.map((x) => [x.san, x.why])).toEqual([['D', 'enough'], ['E', 'floor']]);
  });
});

describe('a repertoire from the book (WP 8.12)', () => {
  it('every move is book; the outline first; the masters choose the rest; the same answers give the same lines', async () => {
    const r = await buildFromBook(plan(), deps());
    expect(texts(r)).toEqual(['1.Nf3 d5 2.b3 Nf6 3.Bb2', '1.Nf3 d5 2.b3 Bg4 3.Bb2', '1.Nf3 b5 2.e4 a6 3.d4', '1.Nf3 Nf6 2.g3 g6 3.Bg2', '1.Nf3 Nf6 2.g3 d5 3.Bg2']);
    // the grounding: the masters' games for every move
    expect(r.lines[0]!.book).toEqual([1000, 600, 100, 50, 40]);
    // the chapters: the outline's first, then the line off the outline by its moves
    expect(r.lines.map((l) => l.chapter)).toEqual(['1.Nf3 d5 2.b3', '1.Nf3 d5 2.b3', '1.Nf3 b5 2.e4', '1.Nf3 Nf6', '1.Nf3 Nf6']);
    expect(r.lines.map((l) => l.order)).toEqual([0, 1, 2, 3, 4]);
    expect(r.chapters.map((c) => [c.name, c.lines, c.auto, c.moves.join(' ')])).toEqual([['1.Nf3 d5 2.b3', 2, false, 'Nf3 d5 b3'], ['1.Nf3 b5 2.e4', 1, false, 'Nf3 b5 e4'], ['1.Nf3 Nf6', 2, true, 'Nf3 Nf6']]);
    // 2...Bg4 is marked to punish
    expect(r.lines[1]!.punish).toEqual([3]);
    // 1...e5 (common at the owner's level, not book) and 1...c5 (20 games) are not prepared; 2...c5 (15 games) neither
    expect(texts(r).some((l) => /^1\.Nf3 (e5|c5)/.test(l) || l.includes('2.b3 c5'))).toBe(false);
    const root = r.positions.get(at('Nf3'))!;
    expect(root.required!.map((x) => [x.san, x.why])).toEqual([['d5', ['book', 'level', 'outline']], ['Nf6', ['book']], ['b5', ['outline']]]);
    expect(r.cut).toBe(null);
    const again = await buildFromBook(plan({ batch: 1 }), deps());
    expect(texts(again)).toEqual(texts(r));
  });

  it('the budget: the outline is always prepared, then the positions met most often, until the lines number the budget', async () => {
    const r = await buildFromBook(plan({ budget: 3 }), deps());
    expect(texts(r)).toEqual(['1.Nf3 d5 2.b3 Nf6 3.Bb2', '1.Nf3 d5 2.b3 Bg4 3.Bb2', '1.Nf3 b5 2.e4 a6 3.d4', '1.Nf3 Nf6 2.g3']);
    expect(r.cut).toBeCloseTo((300 / 950) * 100, 5);
  });

  it('never past the depth; a move of mine the engine rejects gives way to the next book move; with no book move the reply is not prepared', async () => {
    const shallow = await buildFromBook(plan({ depth: 2 }), deps());
    expect(texts(shallow)).toEqual(['1.Nf3 d5 2.b3', '1.Nf3 b5 2.e4', '1.Nf3 Nf6 2.g3']);
    const d = deps();
    // the engine rejects 2.g3 after 1...Nf6 and 2.Bg2 everywhere
    const strict = await buildFromBook(plan(), { ...d, sound: async (_f, _u, san) => san !== 'g3' && san !== 'Bg2' });
    expect(texts(strict)).toContain('1.Nf3 Nf6 2.c4');
    expect(strict.notes.join(' ')).not.toMatch(/outline/);
  });

  it("gate V4 for a book repertoire: a move that is not book fails the line; a reply left unanswered flags the others", async () => {
    const r = await buildFromBook(plan(), deps());
    const all = r.lines.map(() => true);
    const rules = { minGames: 25, depth: 3, flagShare: 5, levelDepth: 3 };
    const ok = gateV4Book(r.lines, all, r.positions, rules);
    expect(ok.gates.map((g) => g.result)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass']);
    // a move the masters did not play
    const odd = [...r.lines];
    odd[3] = { ...odd[3]!, moves: ['Nf3', 'Nf6', 'g3', 'g6', 'h3'] };
    const bad = gateV4Book(odd, all, r.positions, rules);
    expect(bad.gates[3]).toMatchObject({ result: 'fail', at: 4 });
    expect(bad.gates[3]!.detail).toMatch(/3\.h3 is not book: the masters played it in 0 games \(the book rule is 25\)/);
    // the 2...Bg4 line left out: the other line through 2.b3 is flagged
    const missing = gateV4Book(r.lines, [true, false, true, true, true], r.positions, rules);
    expect(missing.gates[0]).toMatchObject({ result: 'flag' });
    expect(missing.gates[0]!.detail).toMatch(/after 1\.Nf3 d5 2\.b3: not answered: Bg4/);
  });

  it('a common reply with no answer is never hidden: named with the reason, and flagged when the book has it (D114)', async () => {
    const rules = { minGames: 25, depth: 3, flagShare: 5, levelDepth: 3 };
    const r = await buildFromBook(plan(), deps());
    const all = r.lines.map(() => true);
    // at the owner's level 1...e5 (40%) and 1...c5 (30%) are common, but the masters hardly play them: named on the report, no line flagged
    const root = (c: ReturnType<typeof gateV4Book>) => c.coverage.find((x) => x.at === '1.Nf3')!;
    const named = gateV4Book(r.lines, all, r.positions, rules);
    expect(root(named).missing).toEqual([
      { san: 'e5', share: 40, of: 'level', why: 'not-book' },
      { san: 'c5', share: 30, of: 'level', why: 'not-book' },
    ]);
    expect(root(named).ok).toBe(false);
    expect(named.gates.every((g) => g.result === 'pass')).toBe(true);
    expect(gapWords(root(named).missing[0]!, 'book')).toBe('40% of the games at your level; too rare among masters to be book');
    // past the owner's depth, only the book's gaps count
    expect(root(gateV4Book(r.lines, all, r.positions, { ...rules, levelDepth: 0 })).missing).toEqual([]);
    // the engine rejects every answer to 1...Nf6 (300 of 950 book games): the reply is a gap, and the lines through it say so
    const strict = await buildFromBook(plan(), { ...deps(), sound: async (_f, _u, san) => san !== 'g3' && san !== 'c4' });
    expect(strict.lines.some((l) => l.moves[1] === 'Nf6')).toBe(false);
    expect(strict.positions.get(at('Nf3'))!.unanswered).toContainEqual({ uci: 'g8f6', san: 'Nf6', games: 300, share: 31.6, levelShare: 0, why: 'no-answer' });
    const gap = gateV4Book(strict.lines, strict.lines.map(() => true), strict.positions, rules);
    // common at the owner's level as well: still a gap of the book past the owner's depth
    const both = new Map(strict.positions);
    const p = both.get(at('Nf3'))!;
    both.set(at('Nf3'), { ...p, unanswered: p.unanswered!.map((u) => ({ ...u, levelShare: 60 })) });
    const deep = gateV4Book(strict.lines, strict.lines.map(() => true), both, { ...rules, levelDepth: 0 });
    expect(root(deep).missing).toEqual([{ san: 'Nf6', share: 31.6, of: 'book', why: 'no-answer' }]);
    expect(gap.gates.map((g) => g.result)).toEqual(strict.lines.map(() => 'flag'));
    expect(gap.gates[0]!.detail).toContain("after 1.Nf3: not answered: Nf6 (31.6% of the masters' games; no sound answer in the book)");
  });

  it('the second book (D124): where the masters hardly play, the strong players\' games ground a move, and only there are they asked', async () => {
    // the strong players: 1...e5 and 1...c5 are common, and the lines past them are theirs
    const STRONG = new Map<string, BookTable>([
      [at('Nf3'), t([['d7d5', 'd5', 3000], ['e7e5', 'e5', 2000], ['c7c5', 'c5', 1000], ['g8f6', 'Nf6', 1000]])],
      [at('Nf3 e5'), t([['f3e5', 'Nxe5', 500]])],
      [at('Nf3 e5 Nxe5'), t([['d7d6', 'd6', 300], ['b8c6', 'Nc6', 100]])],
      [at('Nf3 e5 Nxe5 d6'), t([['e5f3', 'Nf3', 200]])],
      [at('Nf3 e5 Nxe5 Nc6'), t([['e5c6', 'Nxc6', 90]])],
      [at('Nf3 c5'), t([['e2e4', 'e4', 400]])],
    ]);
    const asked: string[] = [];
    const r = await buildFromBook(plan(), { ...deps(), strong: async (fen) => (asked.push(positionKey(fen)), STRONG.get(positionKey(fen)) ?? null) });
    expect(texts(r)).toEqual([
      '1.Nf3 d5 2.b3 Nf6 3.Bb2',
      '1.Nf3 d5 2.b3 Bg4 3.Bb2',
      '1.Nf3 b5 2.e4 a6 3.d4',
      '1.Nf3 Nf6 2.g3 g6 3.Bg2',
      '1.Nf3 Nf6 2.g3 d5 3.Bg2',
      '1.Nf3 c5 2.e4',
      '1.Nf3 e5 2.Nxe5 d6 3.Nf3',
      '1.Nf3 e5 2.Nxe5 Nc6 3.Nxc6',
    ]);
    // each move says what grounds it: the masters' games, and the strong players' where the masters hardly played it
    const e5 = r.lines.find((l) => l.moves[1] === 'e5' && l.moves[3] === 'd6')!;
    expect(e5.book).toEqual([1000, 0, 0, 0, 0]);
    expect(e5.strong).toEqual({ 1: 2000, 2: 500, 3: 300, 4: 200 });
    expect(r.lines[0]!.strong).toBeUndefined();
    const root = r.positions.get(at('Nf3'))!;
    expect(root.required!.map((x) => [x.san, x.strong, x.why])).toEqual([['d5', undefined, ['book', 'level', 'outline']], ['Nf6', undefined, ['book']], ['b5', undefined, ['outline']], ['c5', 1000, ['level']], ['e5', 2000, ['level']]]);
    // a position the masters hardly played: its replies are the strong players'
    expect(r.positions.get(at('Nf3 e5 Nxe5'))).toMatchObject({ by: 'strong', required: [{ san: 'd6', strong: 300, why: ['strong'] }, { san: 'Nc6', strong: 100, why: ['strong'] }] });
    // asked only where the masters' games do not settle it, and once a position
    expect(asked).toContain(at('Nf3'));
    expect(asked).toContain(at('Nf3 e5'));
    expect(asked).not.toContain(at(''));
    expect(asked).not.toContain(at('Nf3 d5 b3'));
    expect(new Set(asked).size).toBe(asked.length);
    // V4: with the second book every move is book; without it, 1...e5 is not
    const rules = { minGames: 25, depth: 3, flagShare: 5, levelDepth: 3 };
    const all = r.lines.map(() => true);
    const v4 = gateV4Book(r.lines, all, r.positions, { ...rules, strong: true });
    expect(v4.gates.map((g) => g.result)).toEqual(r.lines.map(() => 'pass'));
    expect(v4.gates[6]!.detail).toBe("every move is book (some by the strong players' games)");
    expect(v4.gates[0]!.detail).toBe('every move is book');
    expect(v4.coverage.find((c) => c.at === '1.Nf3 e5 2.Nxe5')).toMatchObject({ source: 'strong', games: 400, covered: 100, ok: true });
    const masters = gateV4Book(r.lines, all, r.positions, rules);
    expect(masters.gates[6]!.detail).toMatch(/^e5 is not book: the masters played it in 0 games \(the book rule is 25\)/);
    // a reply only the strong players' games ground, left out: the gap is of theirs
    const left = gateV4Book(r.lines, [true, true, true, true, true, true, true, false], r.positions, { ...rules, strong: true });
    expect(left.gates[6]!.detail).toContain("after 1.Nf3 e5 2.Nxe5: not answered: Nc6 (25% of the strong players' games)");
  });

  it('picked lines (D125): their moves are played and their replies prepared, and a line going on from one is in its chapter', async () => {
    const picked = readOutline({
      id: 'picked',
      name: 'Picked',
      colour: 'white',
      chapters: [
        { name: 'The b3 lines', moves: '1. Nf3 d5', lines: ['1. Nf3 d5 2. b3 Bg4 3. Bb2'] },
        { name: 'Side lines', lines: [{ moves: '1. Nf3 b5 2. e4 a6 3. d4', source: 'a study' }] },
      ],
    });
    if (!picked.ok) throw new Error(picked.problems.join('; '));
    const r = await buildFromBook(plan({ outline: picked.outline }), deps());
    expect(texts(r)).toEqual(['1.Nf3 d5 2.b3 Nf6 3.Bb2', '1.Nf3 d5 2.b3 Bg4 3.Bb2', '1.Nf3 b5 2.e4 a6 3.d4', '1.Nf3 Nf6 2.g3 g6 3.Bg2', '1.Nf3 Nf6 2.g3 d5 3.Bg2']);
    expect(r.lines.map((l) => l.chapter)).toEqual(['The b3 lines', 'The b3 lines', 'Side lines', '1.Nf3 Nf6', '1.Nf3 Nf6']);
    // 1...b5 is prepared because a picked line plays it
    expect(r.positions.get(at('Nf3'))!.required!.find((x) => x.san === 'b5')!.why).toEqual(['outline']);
  });

  it('asks what players at the owner\'s level reply everywhere, even down a path they hardly play (another order of moves may be common)', async () => {
    const asked: string[] = [];
    const d = deps();
    // 1...b5 is in none of the level\'s games after 1.Nf3, yet the position after 2.e4 is asked about
    await buildFromBook(plan(), { ...d, level: async (fen) => (asked.push(positionKey(fen)), d.level(fen)) });
    expect(asked).toContain(at('Nf3 b5 e4'));
    expect(new Set(asked).size).toBe(asked.length);
    // a question that cannot be answered stops the build
    await expect(buildFromBook(plan(), { ...d, level: async () => { throw new Error('no answer'); } })).rejects.toThrow('no answer');
  });
});
