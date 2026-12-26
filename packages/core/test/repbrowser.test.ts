import { describe, expect, it } from 'vitest';
import { START_FEN, browserPositions, playLine, positionKey, type RepLine } from '../src/index.ts';

const line = (moves: string, chapter?: string): { body: RepLine; waiting: boolean } => ({
  body: { repertoire: 1, colour: 'white', startFen: START_FEN, moves: moves.split(' '), chapter } as RepLine,
  waiting: false,
});
const at = (moves: string) => {
  const r = playLine(START_FEN, moves ? moves.split(' ') : []);
  return positionKey(r.fens.at(-1)!);
};

describe('the repertoire browser', () => {
  it('knows which chapters pass through a position, also when two start at the same one', () => {
    const p = browserPositions(
      [line('Nf3 Nf6 b3 g6 Bb2 Bg7 g3 d6 Bg2', 'without ...d5'), line('Nf3 Nf6 b3 g6 Bb2 Bg7 g3 d5 Bg2', 'with ...d5'), line('Nf3 c5 b3', 'against ...c5')],
      new Map(),
      new Map([
        ['without ...d5', { n: 0, ply: 4 }],
        ['with ...d5', { n: 1, ply: 4 }],
        ['against ...c5', { n: 2, ply: 2 }],
      ]),
    );
    expect(p[at('')]!.chapters).toBeUndefined(); // before any chapter starts
    expect(p[at('Nf3 Nf6 b3 g6')]!.chapters).toEqual([0, 1]);
    expect(p[at('Nf3 Nf6 b3 g6 Bb2 Bg7 g3 d6')]!.chapters).toEqual([0]);
    expect(p[at('Nf3 Nf6 b3 g6 Bb2 Bg7 g3 d5')]!.chapters).toEqual([1]);
    expect(p[at('Nf3 c5')]!.chapters).toEqual([2]);
  });

  it('a line that ends where its chapter starts is in the chapter from its last move', () => {
    const p = browserPositions([line('d3 Nf6', '1.d3')], new Map(), new Map([['1.d3', { n: 0, ply: 2 }]]));
    expect(p[at('')]!.chapters).toBeUndefined();
    expect(p[at('d3')]!.chapters).toEqual([0]);
  });

  it('gives the move of mine, the replies prepared, and what still waits', () => {
    const p = browserPositions([{ ...line('Nf3 d5 b3'), waiting: true }, line('Nf3 c5 b3')], new Map());
    expect(p[at('')]!.mine).toMatchObject({ san: 'Nf3', uci: 'g1f3' });
    expect(p[at('')]!.mine!.waiting).toBeUndefined(); // a live line makes the move live
    expect(p[at('Nf3')]!.replies).toEqual([
      { san: 'd5', uci: 'd7d5', waiting: true },
      { san: 'c5', uci: 'c7c5', waiting: undefined },
    ]);
  });
});
