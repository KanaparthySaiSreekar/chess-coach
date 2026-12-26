import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LESSON_BANDS, START_FEN, checkAssert, gateV1Game, gateV1Lesson, gateV8Game, gateV8Lesson, positionsOf, problemPuzzle, type Lesson, type LessonFile, type LessonStep, type ModelGame, type ModelGameFile, type WorkedExample } from '../src/index.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'content');
const lessons = (JSON.parse(readFileSync(path.join(root, 'lessons.json'), 'utf8')) as LessonFile).lessons;
const games = (JSON.parse(readFileSync(path.join(root, 'model-games.json'), 'utf8')) as ModelGameFile).games;

// 1.e4 e5 2.Qh5 Nc6 3.Bc4 Nf6 4.Qxf7#, from the third move on
const example = (over: Partial<WorkedExample> = {}): WorkedExample => ({
  kind: 'worked_example',
  fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
  line: ['Qxf7#'],
  words: ['Look at the pawn next to the king.', 'It is over.'],
  assert: [{ is: 'checkmate' }],
  ...over,
});
const problem = { fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', solution: ['Rd8#'], ask: 'Their king has no way out. How do you use that?', explanation: 'The king cannot step up.' };
const lesson = (over: Partial<Lesson> = {}): Lesson => ({
  id: 'x',
  band: '400–700',
  title: 'A lesson',
  about: 'What it is for.',
  steps: [
    example(),
    { kind: 'matching_problem', problems: [problem] },
    { kind: 'theme_set', from: { themes: ['mateIn1'], rating: [400, 800], count: 4 } },
    { kind: 'mixed_set', from: { themes: ['mateIn1', 'fork'], rating: [400, 800], count: 4 } },
  ],
  ...over,
});

describe('gate V1 for a lesson', () => {
  it('passes legal lines and problems, and names the move that is not legal', () => {
    expect(gateV1Lesson(lesson())).toEqual({ gate: 'V1', result: 'pass' });
    expect(gateV1Lesson(lesson({ steps: [example({ line: ['Qxf7#', 'Kxf7'] })] })).detail).toBe('step 1: move 2 (Kxf7) is not legal');
    expect(gateV1Lesson(lesson({ steps: [example({ fen: 'nonsense' })] })).result).toBe('fail');
    expect(gateV1Lesson(lesson({ steps: [example({ line: [] })] })).detail).toContain('no moves');
    expect(gateV1Lesson(lesson({ steps: [example(), { kind: 'matching_problem', problems: [{ ...problem, solution: ['Rd9'] }] }] })).detail).toContain('step 2, problem 1');
  });

  it('gives the positions of a line', () => {
    const r = positionsOf(START_FEN, ['e4', 'e5']);
    expect(r).toMatchObject({ ok: true, sans: ['e4', 'e5'], squares: [['e2', 'e4'], ['e7', 'e5']] });
    expect(positionsOf(START_FEN, ['e4', 'e4'])).toEqual({ ok: false, at: 1 });
  });

  it('turns a problem into a puzzle with its other answers', () => {
    expect(problemPuzzle({ ...problem, accepted: ['Rd7'] }, 'backRankMate')).toMatchObject({ solution: ['Rd8#'], accepted: { 0: ['Rd7'] }, themes: ['backRankMate'] });
    expect(problemPuzzle(problem).accepted).toBeUndefined();
  });
});

describe('the assertions the rules settle', () => {
  it('mate, stalemate and check are read from the board', () => {
    expect(checkAssert(example(), { is: 'checkmate' })).toEqual({ ok: true });
    expect(checkAssert(example(), { is: 'stalemate' })).toMatchObject({ ok: false, detail: 'after Qxf7# it is not stalemate' });
    expect(checkAssert(example(), { is: 'check', at: 0 })).toMatchObject({ ok: false, detail: 'in the first position nobody is in check' });
    const stale = example({ fen: '7k/8/5K2/6Q1/8/8/8/8 w - - 0 1', line: ['Qg6'] });
    expect(checkAssert(stale, { is: 'stalemate' })).toEqual({ ok: true });
    expect(checkAssert(example(), { is: 'checkmate', at: 5 })).toMatchObject({ ok: false });
  });

  it('a false assertion about what a line wins is caught', () => {
    // a knight fork that wins the queen: Nc7+ and Nxa8 wins a rook, not a queen
    const fork = example({ fen: 'r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1', line: ['Nc7+', 'Kd7', 'Nxa8'] });
    expect(checkAssert(fork, { is: 'wins', piece: 'rook' })).toEqual({ ok: true });
    expect(checkAssert(fork, { is: 'wins', piece: 'queen' })).toMatchObject({ ok: false, detail: 'the line does not win a queen' });
    // a rook taken for a queen given is no gain
    const bad = example({ fen: 'r3k3/8/8/8/8/8/8/Q3K3 w - - 0 1', line: ['Qxa8+'] });
    expect(checkAssert(bad, { is: 'wins', piece: 'rook' })).toEqual({ ok: true });
    const trade = example({ fen: '1r2k3/r7/8/8/8/8/8/Q3K3 w - - 0 1', line: ['Qxa7', 'Rb1+', 'Kd2'] });
    expect(checkAssert(trade, { is: 'wins', piece: 'rook' })).toEqual({ ok: true });
  });

  it('what only the engine can settle is left to it', () => {
    for (const is of ['only_move', 'winning', 'draw'] as const) expect(checkAssert(example(), { is })).toBeNull();
    expect(checkAssert(example({ wrong: [0] }), { is: 'sound' })).toMatchObject({ ok: false });
  });
});

describe('gate V8 for a lesson', () => {
  const v8 = (l: Lesson, all: Lesson[] = [l]) => gateV8Lesson(l, all).detail ?? 'pass';
  it('wants the idea shown first, tried next, then practised and mixed', () => {
    const l = lesson();
    expect(v8(l)).toBe('pass');
    expect(v8({ ...l, steps: l.steps.slice(1) })).toContain('must be a worked example');
    expect(v8({ ...l, steps: [l.steps[0]!, ...l.steps.slice(2)] })).toContain('a matching problem must follow');
    expect(v8({ ...l, steps: l.steps.slice(0, 3) })).toContain('end with a mixed set');
    const played: LessonStep = { kind: 'endgame', topic: 'square', solve: 2 };
    expect(v8({ ...l, steps: [...l.steps.slice(0, 2), played] })).toBe('pass');
  });

  it('wants words for each move, short ones, and something asserted', () => {
    const with1 = (e: Partial<WorkedExample>) => v8(lesson({ steps: [example(e), ...lesson().steps.slice(1)] }));
    expect(with1({ words: ['Only one.'] })).toContain('1 texts for 1 moves');
    expect(with1({ words: ['One. Two. Three. Four.', 'End.'] })).toContain('too long');
    expect(with1({ words: ['', 'End.'] })).toContain('need words');
    expect(with1({ assert: [] })).toContain('nothing in it is asserted');
  });

  it('wants the lessons it needs to come before it', () => {
    const a = lesson({ id: 'a' });
    const b = lesson({ id: 'b', needs: ['a'] });
    expect(v8(b, [a, b])).toBe('pass');
    expect(v8(b, [b, a])).toContain('comes after it');
    expect(v8(b, [b])).toContain('not a lesson');
  });
});

describe('the gates for a model game', () => {
  const g = (over: Partial<ModelGame> = {}): ModelGame => ({ id: 'g', band: '400–700', title: 'Short', white: 'A', black: 'B', year: 1900, about: 'A short one.', moves: ['f3', 'e5', 'g4', 'Qh4#'], words: ['One.', 'Two.', 'Three.', 'Four.'], guess: [3], ...over });
  it('a sentence for every move, and guesses of one side only', () => {
    expect(gateV1Game(g(), START_FEN).result).toBe('pass');
    expect(gateV8Game(g()).result).toBe('pass');
    expect(gateV1Game(g({ moves: ['f3', 'e5', 'g4', 'Qh5#'] }), START_FEN).detail).toBe('move 4 (Qh5#) is not legal');
    expect(gateV1Game(g({ guess: [1, 2] }), START_FEN).detail).toContain('both sides');
    expect(gateV1Game(g({ guess: [9] }), START_FEN).result).toBe('fail');
    expect(gateV8Game(g({ words: ['One.', '', 'Three.', 'Four.'] })).detail).toContain('move 2 (e5) has no words');
    expect(gateV8Game(g({ guess: [] })).detail).toContain('no move to guess');
  });
});

describe('the lessons and games that ship', () => {
  it('every lesson passes the gates that need no engine', () => {
    expect(new Set(lessons.map((l) => l.id)).size).toBe(lessons.length);
    for (const l of lessons) {
      expect(gateV1Lesson(l), l.id).toEqual({ gate: 'V1', result: 'pass' });
      expect(gateV8Lesson(l, lessons), l.id).toEqual({ gate: 'V8', result: 'pass' });
      for (const s of l.steps) if (s.kind === 'worked_example') for (const a of s.assert) expect(checkAssert(s, a)?.ok ?? true, `${l.id}: ${a.is}`).toBe(true);
    }
    for (const band of LESSON_BANDS) expect(lessons.filter((l) => l.band === band).length).toBeGreaterThanOrEqual(8);
    // the bands come in order
    expect(lessons.map((l) => LESSON_BANDS.indexOf(l.band))).toEqual(lessons.map((l) => LESSON_BANDS.indexOf(l.band)).sort());
  });

  it('every model game passes the gates that need no engine', () => {
    for (const g of games) {
      expect(gateV1Game(g, START_FEN), g.id).toEqual({ gate: 'V1', result: 'pass' });
      expect(gateV8Game(g), g.id).toEqual({ gate: 'V8', result: 'pass' });
    }
  });
});
