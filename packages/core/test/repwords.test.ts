import { describe, expect, it } from 'vitest';
import { START_FEN, forcingReplies, moveReasons, playLine, wordsFromFacts } from '../src/index.ts';

// TRACKER D114: the words phrased from the facts, and the two reasons that were worded wrongly
// (71 "adds a defender" where the piece defended it already, 22 "attacks" where nothing new attacks it).

const after = (moves: string) => {
  const r = playLine(START_FEN, moves.split(' '));
  if (!r.ok) throw new Error(moves);
  return r.fens.at(-1)!;
};
const texts = (fen: string, san: string, you: 'white' | 'black') => moveReasons(fen, san, you).map((r) => r.text).filter(Boolean);

describe('a reason says only what the move changes', () => {
  it('"adds a defender" only where the piece defended nothing before', () => {
    // the queen steps from d1 to d2 and goes on guarding the knight on d4: no new defender
    const dragon = after('Nf3 g6 e4 c5 d4 cxd4 Nxd4 Bg7 c4 Nc6 Be3 Nf6 Nc3 O-O Be2 d6 O-O Bd7');
    expect(texts(dragon, 'Qd2', 'white').join(' ')).not.toMatch(/adds a defender/);
    // the bishop from f8 to e7 goes on guarding the pawn on c5
    expect(texts(after('e4 c5 f4 d5 Nc3 dxe4 Nxe4 e6 Nf3 Nc6 g3'), 'Be7', 'black').join(' ')).not.toMatch(/adds a defender/);
    // a real new defender is still named, and "guards" is still known for the validator
    expect(texts(after('e4 e5 Nf3 Nc6 Bc4'), 'd6', 'black')).toContain('it adds a defender to your pawn on {sq:e5}');
    expect(moveReasons(dragon, 'Qd2', 'white').map((r) => r.tag)).toContain('guards');
  });

  it('"attacks" only when a piece attacks it that did not before; else it can now be taken', () => {
    // 4...Qa5 pins the knight on c3: the pawn on e4 can be taken, but no new piece attacks it
    const pin = after('Nf3 d6 d4 Nf6 Nc3 c6 e4');
    expect(moveReasons(pin, 'Qa5', 'white').find((r) => r.tag === 'exposes')?.text).toBe('it means your pawn on {sq:e4} can now be taken');
    expect(moveReasons(pin, 'Qa5', 'white').some((r) => r.tag === 'attacks')).toBe(false);
    // Nf3 does attack the pawn on e5
    expect(moveReasons(after('e4 e5'), 'Nf3', 'white').find((r) => r.tag === 'attacks')?.text).toBe('it attacks their pawn on {sq:e5}');
    // the safety check still counts it as a threat of theirs, in words that are true
    const replies = forcingReplies(after('Nf3 d6 d4 Nf6 Nc3 c6'), 'e4', { threats: true })!.replies;
    expect(replies.find((r) => r.san === 'Qa5')).toMatchObject({ threat: true, exposes: true, attacks: 'your pawn on {sq:e4}' });
  });
});

describe('words from the facts', () => {
  const facts = [
    'good_move: {m:Bd3} is also a good move for you: no material changes hands. Why: it develops your bishop; it adds a defender to your pawn on {sq:e4}.',
    'best_move: Your strongest move is {m:O-O}: no material changes hands. Why: it castles: your king gets safer and the rook comes into play; it protects your knight on {sq:f3}.',
    'graded: Their last move {m:dxc4} was a good, safe move for them: they win a pawn. Why: it takes your pawn on {sq:c4}; it attacks your knight on {sq:b3}.',
  ];

  it('says the reasons of the fact about the move, and nothing else', () => {
    expect(wordsFromFacts({ key: 'k', move: 'Bd3', last: 'dxc4', facts }, 1)).toEqual({
      why: '{m:Bd3} develops your bishop and adds a defender to your pawn on {sq:e4}.',
      idea: 'Their move {m:dxc4} takes your pawn and attacks your knight on {sq:b3}.',
    });
    // "castles" keeps its explanation at the end
    expect(wordsFromFacts({ key: 'k', move: 'O-O', facts }, 0).why).toBe('{m:O-O} castles and protects your knight on {sq:f3}: your king gets safer and the rook comes into play.');
    // a move with no reason gets no words; a position two moves lead to has no idea
    expect(wordsFromFacts({ key: 'k', move: 'h3', last: 'dxc4', facts }, 2)).toEqual({ why: undefined, idea: undefined });
  });
});
