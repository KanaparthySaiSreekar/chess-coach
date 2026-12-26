import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { START_FEN, chapterOf, outlineSans, playLine, positionKey, readOutline, type Outline, type RepLine } from '../src/index.ts';

// PLAN WP 8.12: a repertoire's outline, the owner's moves chapter by chapter (D10, D11).

const at = (moves: string) => {
  const r = playLine(START_FEN, moves ? moves.split(' ') : []);
  if (!r.ok) throw new Error(moves);
  return positionKey(r.fens.at(-1)!);
};
const line = (moves: string): RepLine => ({ repertoire: 0, colour: 'white', startFen: START_FEN, moves: moves.split(' ') });

const reti = (() => {
  const r = readOutline(JSON.parse(readFileSync(new URL('../../../content/repertoires/reti-nimzo-larsen.json', import.meta.url), 'utf8')));
  if (!r.ok) throw new Error(r.problems.join('; '));
  return r.outline;
})();

describe('an outline (WP 8.12)', () => {
  it('reads PGN-style moves', () => {
    expect(outlineSans('1. Nf3 d5 2. b3 *')).toEqual(['Nf3', 'd5', 'b3']);
    expect(outlineSans('1.Nf3 d5 2.b3 Bg4 3...e6')).toEqual(['Nf3', 'd5', 'b3', 'Bg4', 'e6']);
  });

  it('the committed Réti outline reads with no problems: the owner moves and the replies they want a chapter for', () => {
    expect(reti.colour).toBe('white');
    expect(reti.chapters).toHaveLength(27);
    expect(reti.mine.get(at(''))?.san).toBe('Nf3');
    expect(reti.mine.get(at('Nf3 d5'))?.san).toBe('b3');
    expect(reti.mine.get(at('Nf3 Nf6'))?.san).toBe('b3');
    expect(reti.mine.get(at('Nf3 f5'))?.san).toBe('b3');
    expect(reti.mine.get(at('Nf3 c5'))?.san).toBe('b3');
    expect(reti.mine.get(at('Nf3 g6'))?.san).toBe('e4');
    expect(reti.mine.get(at('Nf3 b6'))?.san).toBe('e4');
    expect(reti.mine.get(at('Nf3 b5'))?.san).toBe('e4');
    expect(reti.mine.get(at('Nf3 Nc6'))?.san).toBe('d4');
    expect(reti.mine.get(at('Nf3 d6'))?.san).toBe('d4');
    expect(reti.mine.get(at('Nf3 d6 d4 Nf6'))?.san).toBe('Nc3');
    expect(reti.mine.get(at('Nf3 g6 e4 c5'))?.san).toBe('d4');
    // where the masters' usual move left the 2.b3 setup, the owner's choice (Q30)
    expect(reti.mine.get(at('Nf3 e6'))?.san).toBe('b3');
    expect(reti.mine.get(at('Nf3 d6 d4 g6'))?.san).toBe('e4');
    // every first move of Black the chapters name is prepared
    expect((reti.forced.get(at('Nf3')) ?? []).map((m) => m.san).sort()).toEqual(['Nc6', 'Nf6', 'b5', 'b6', 'c5', 'd5', 'd6', 'e6', 'f5', 'g6']);
    // the two chapters on the same moves are told apart by ...d5
    const names = reti.chapters.map((c) => c.name);
    expect(names).toContain('1...Nf6 2.b3 g6: Black plays with ...d5');
    expect(names).toContain('1.Nf3 Nf6 2.b3 c5');
  });

  it('a chapter with an illegal move, a conflict between chapters, or a chapter twice is refused with the reason', () => {
    const bad = readOutline({ id: 'x', name: 'X', colour: 'white', chapters: [{ moves: '1. Nf3 d5 2. Bb5' }] });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems[0]).toMatch(/chapter 1 \(1\. Nf3 d5 2\. Bb5\): 2\.Bb5 is not a legal move after 1\.Nf3 d5/);
    const conflict = readOutline({ id: 'x', name: 'X', colour: 'white', chapters: [{ moves: '1. Nf3 d5 2. b3' }, { moves: '1. Nf3 d5 2. c4' }] });
    expect(!conflict.ok && conflict.problems[0]).toMatch(/chapter 2 .*plays c4, but chapter 1 plays b3 there/);
    const twice = readOutline({ id: 'x', name: 'X', colour: 'white', chapters: [{ moves: '1. Nf3 d5' }, { moves: '1. Nf3 d5' }] });
    expect(!twice.ok && twice.problems[0]).toMatch(/the same as chapter 1/);
    expect(readOutline({ id: 'Bad Id', name: 'X', colour: 'white', chapters: [] }).ok).toBe(false);
  });

  it("a line's chapter: the deepest chapter it passes through, by position, with ...d5 or without; a line off the outline gets its own", () => {
    const o: Outline = reti;
    expect(chapterOf(line('Nf3 Nf6 b3 g6 Bb2 Bg7 g3 d5'), o).name).toBe('1...Nf6 2.b3 g6: Black plays with ...d5');
    expect(chapterOf(line('Nf3 Nf6 b3 g6 Bb2 Bg7 g3 O-O'), o).name).toBe('1...Nf6 2.b3 g6: Black plays without ...d5');
    // a transposition: 1...Nf6 2.b3 d5 is the chapter 1...d5 2.b3 Nf6
    expect(chapterOf(line('Nf3 Nf6 b3 d5 Bb2'), o).name).toBe('1.Nf3 d5 2.b3 Nf6');
    expect(chapterOf(line('Nf3 d6 d4 g6 e4'), o).name).toBe('1...d6 2.d4 g6 3.e4');
    expect(chapterOf(line('Nf3 d6 d4 Bg4 c4'), o).name).toBe('1...d6: sidelines on moves 2 and 3');
    expect(chapterOf(line('Nf3 d6 d4 Nf6 Nc3 Nbd7 e4'), o).name).toBe('1.Nf3 d6 2.d4 Nf6 3.Nc3 Nbd7');
    // 1...e6 2.b3 Nf6 transposes into the chapter 1...Nf6 2.b3 e6
    expect(chapterOf(line('Nf3 e6 b3 Nf6 Bb2'), o).name).toBe('1.Nf3 Nf6 2.b3 e6');
    expect(chapterOf(line('Nf3 e6 b3 d5 Bb2'), o).name).toBe('1...e6 2.b3');
    const off = chapterOf(line('Nf3 c6 b3 d5 Bb2'), o, () => 'Zukertort Opening');
    expect(off).toEqual({ name: '1.Nf3 c6 (Zukertort Opening)', index: 27, auto: true, ply: 2 });
    // a chapter starts at its position: the moves to it
    expect(chapterOf(line('Nf3 Nf6 b3 d5 Bb2'), o).ply).toBe(4);
  });
});

describe('picked lines in an outline (D125)', () => {
  const picked = (() => {
    const r = readOutline({
      id: 'p',
      name: 'P',
      colour: 'white',
      linesBy: 'claude',
      secondBook: true,
      budget: 600,
      chapters: [
        { name: 'A', moves: '1. e4 e5 2. Nf3' },
        { name: 'Quick', lines: ['1. e4 e5 2. Nf3 Nc6 3. Bb5', { moves: '1. e4 c5 2. Nf3', source: 'a study' }] },
        { name: 'B', moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4' },
        { name: 'C', moves: '1. e4 c5 2. Nf3' },
      ],
    });
    if (!r.ok) throw new Error(r.problems.join('; '));
    return r.outline;
  })();

  it('reads the lines, their sources and the settings of the outline; their moves are the outline\'s', () => {
    expect([picked.linesBy, picked.secondBook, picked.budget]).toEqual(['claude', true, 600]);
    const quick = picked.chapters[1]!;
    expect(quick.root).toBe(false);
    expect(quick.lines.map((l) => [l.sans.join(' '), l.source])).toEqual([['e4 e5 Nf3 Nc6 Bb5', undefined], ['e4 c5 Nf3', 'a study']]);
    // a chapter with only picked lines starts where they part
    expect(quick.sans).toEqual(['e4']);
    expect(picked.mine.get(at('e4 e5 Nf3 Nc6'))?.san).toBe('Bb5');
    expect(picked.forced.get(at('e4 e5 Nf3'))?.map((m) => m.san)).toEqual(['Nc6']);
    expect(picked.onLines.has(at('e4 c5 Nf3'))).toBe(true);
    expect(picked.onPath.has(at('e4 e5 Nf3 Nc6 Bb5'))).toBe(true);
    // which moves are the chapters' own, and which only a picked line's
    expect(picked.fromChapters.has(`${at('e4 e5')} g1f3`)).toBe(true);
    expect(picked.fromChapters.has(`${at('e4 e5 Nf3 Nc6')} f1b5`)).toBe(true);
    expect(picked.fromChapters.has(`${at('e4 e5 Nf3')} b8c6`)).toBe(true);
    expect(picked.fromChapters.has(`${at('')} e2e4`)).toBe(true);
    const q = readOutline({ id: 'q', name: 'Q', colour: 'white', chapters: [{ moves: '1. e4 e5' }, { lines: ['1. e4 e5 2. Nf3 Nc6 3. Bb5'] }] });
    expect(q.ok && [q.outline.fromChapters.has(`${at('e4 e5')} g1f3`), q.outline.fromChapters.has(`${at('e4')} e7e5`)]).toEqual([false, true]);
    // an outline without them is as before
    expect([reti.secondBook, reti.budget, reti.chapters.every((c) => c.root && !c.lines.length)]).toEqual([false, undefined, true]);
  });

  it("a line going on from a picked line is in that line's chapter, unless it passes a chapter's position further on; at the same place the picked line", () => {
    expect(chapterOf(line('e4 e5 Nf3 Nc6 Bb5 Nf6 O-O'), picked)).toEqual({ name: 'Quick', index: 1, auto: false, ply: 1 });
    expect(chapterOf(line('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6'), picked).name).toBe('B');
    expect(chapterOf(line('e4 e5 Nf3 d6 d4'), picked).name).toBe('A');
    // chapter C's position is where the second picked line ends
    expect(chapterOf(line('e4 c5 Nf3 d6 d4'), picked).name).toBe('Quick');
    expect(chapterOf(line('e4 e6 d4'), picked).auto).toBe(true);
    // leaving a picked line after one of the opponent's moves (D128): the chapter of the lines
    expect(chapterOf(line('e4 c5 c3 d5 exd5'), picked)).toEqual({ name: 'Quick', index: 1, auto: false, ply: 1 });
    // two picked lines ending in one position by different orders of moves: the one the line follows
    const twins = readOutline({
      id: 't',
      name: 'T',
      colour: 'white',
      chapters: [
        { name: 'Via Nc6', lines: ['1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3'] },
        { name: 'Via Nf6', lines: ['1. e4 e5 2. Nf3 Nf6 3. Bc4 Nc6 4. d3'] },
      ],
    });
    if (!twins.ok) throw new Error(twins.problems.join('; '));
    expect(chapterOf(line('e4 e5 Nf3 Nf6 Bc4 Nc6 d3 Be7 O-O'), twins.outline).name).toBe('Via Nf6');
    expect(chapterOf(line('e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7 O-O'), twins.outline).name).toBe('Via Nc6');
  });

  it('for Black, a first move of White\'s is enough; the picked line followed furthest decides, then the chapter with more of them (D128)', () => {
    const r = readOutline({
      id: 'b',
      name: 'B',
      colour: 'black',
      chapters: [
        { name: 'Quick', lines: ['1. e4 e6 2. d4 d5', '1. Nf3 e6 2. g3 d5'] },
        { name: 'Reti', lines: ['1. Nf3 e6 2. c4 d5 3. g3 Nf6', '1. Nf3 e6 2. b3 d5'] },
        { name: 'Sides', lines: ['1. b3 e6 2. Bb2 d5', '1. f4 e6 2. Nf3 d5'] },
      ],
    });
    if (!r.ok) throw new Error(r.problems.join('; '));
    const black = (moves: string): RepLine => ({ ...line(moves), colour: 'black' });
    expect(chapterOf(black('b3 e6 e3 d5'), r.outline)).toEqual({ name: 'Sides', index: 2, auto: false, ply: 0 });
    expect(chapterOf(black('b3 d5 Bb2'), r.outline).name).toBe('Sides');
    expect(chapterOf(black('Nf3 e6 c4 d5 Nc3 Nf6'), r.outline).name).toBe('Reti');
    expect(chapterOf(black('Nf3 e6 e4 d5'), r.outline).name).toBe('Reti');
    expect(chapterOf(black('g3 d5 Bg2'), r.outline).auto).toBe(true);
    // a line from a set-up position is not compared with the picked lines
    expect(chapterOf({ ...black('e6 Nf3'), startFen: 'rnbqkbnr/pppppppp/8/8/1P6/8/P1PPPPPP/RNBQKBNR b KQkq - 0 1' }, r.outline).auto).toBe(true);
  });

  it('a picked line that is not legal, does not start with its chapter, ends on the opponent\'s move, comes twice or plays another move of mine is refused', () => {
    const problems = (chapters: unknown[]) => {
      const r = readOutline({ id: 'x', name: 'X', colour: 'white', chapters });
      return r.ok ? [] : r.problems;
    };
    expect(problems([{ moves: '1. e4 e5', lines: ['1. e4 e5 2. Nf3 Nc6'] }])[0]).toMatch(/chapter 1, line 1: it ends on the opponent's move \(Nc6\): end it with a move of mine/);
    expect(problems([{ moves: '1. e4 e5', lines: ['1. e4 c5 2. Nf3'] }])[0]).toMatch(/chapter 1, line 1: it does not start with the chapter's moves \(1\. e4 e5\)/);
    expect(problems([{ lines: ['1. e4 e5 2. Ke3'] }])[0]).toMatch(/chapter 1, line 1 .*Ke3 is not a legal move/);
    expect(problems([{ lines: ['1. e4 e5 2. Nf3'] }, { lines: ['1.e4 e5 2.Nf3'] }])[0]).toMatch(/chapter 2, line 1: the same as chapter 1, line 1/);
    expect(problems([{ lines: ['1. e4 e5 2. Nf3'] }, { lines: ['1. e4 e5 2. Bc4'] }])[0]).toMatch(/chapter 2, line 1 .*plays Bc4, but chapter 1, line 1 plays Nf3 there/);
    expect(problems([{ name: 'Empty' }])[0]).toMatch(/chapter 1 \(Empty\): it has no moves and no lines/);
    expect(problems([{ lines: [{ source: 'x' }] }])[0]).toMatch(/a line is its moves, or an object with "moves"/);
  });
});
