import { describe, expect, it } from 'vitest';
import { addMove, hasHighlights, highlights, importPgn, lengthText, newTree, tune, videoCaption, videoGame, videoLength, videoMusic, videoOutcome, videoProblem, videoShots, type MoveTree, type VideoOptions } from '../src/index.ts';

// a short game with one slip that has a better move, one fine move, and mate at the end
function scholar(): MoveTree {
  const r = importPgn('1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0');
  if (!r.ok) throw new Error('bad test game');
  const tree = r.tree;
  let id = tree.root;
  const line = [id];
  while (tree.nodes[id]!.children[0]) line.push((id = tree.nodes[id]!.children[0]!));
  tree.nodes[line[0]!]!.gauge = { white: 52 };
  tree.nodes[line[3]!]!.judged = { label: 'great' } as never;
  tree.nodes[line[6]!]!.judged = { label: 'blunder', why: 'it allows checkmate in one', best: 'g6' } as never;
  tree.nodes[line[7]!]!.judged = { label: 'best', best: 'Qxf7#' } as never;
  return tree;
}
const info = { white: 'You', black: 'Pawnstar', result: '1-0', you: 'white' as const, moments: [6] };
const all: VideoOptions = { moves: 'all', pace: 'normal', from: 1, to: 7, labels: true, names: true };

describe('a video of a game (I21)', () => {
  it('only a finished game, never course material, never while a moment is open', () => {
    const ok = { tab: 'analysis', board: 'analysis', game: { result: '1-0' }, moves: 20 } as const;
    expect(videoProblem(ok)).toBeNull();
    expect(videoProblem({ ...ok, board: 'review' })).toBeNull();
    for (const board of ['course', 'session'] as const) expect(videoProblem({ ...ok, board })).toMatch(/Course/);
    expect(videoProblem({ ...ok, tab: 'games' })).not.toBeNull();
    expect(videoProblem({ ...ok, tab: 'play' })).toMatch(/My games/);
    expect(videoProblem({ ...ok, game: undefined })).toMatch(/My games/);
    for (const result of ['*', '', '?']) expect(videoProblem({ ...ok, game: { result } })).toMatch(/finished/);
    expect(videoProblem({ ...ok, moves: 0 })).toMatch(/no moves/);
    expect(videoProblem({ ...ok, looking: true })).toMatch(/with the coach/);
  });

  it('reads the game from the board: each move, its label, and the better move only for a slip', () => {
    const g = videoGame(scholar(), info);
    expect(g.moves.map((m) => m.number + m.san)).toEqual(['1.e4', '1...e5', '2.Bc4', '2...Nc6', '3.Qh5', '3...Nf6', '4.Qxf7#']);
    expect(g.moves[5]).toMatchObject({ by: 'black', from: 'g8', to: 'f6', label: 'blunder', best: { san: 'g6', from: 'g7', to: 'g6' } });
    expect(g.moves[6]!.best).toBeUndefined();
    expect(g.startWin).toBe(52);
    expect([videoOutcome(g), videoOutcome({ ...g, you: 'black' }), videoOutcome({ ...g, result: '1/2-1/2' }), videoOutcome({ ...g, you: undefined })]).toEqual(['win', 'loss', 'draw', undefined]);
  });

  it('a variation is left out', () => {
    const tree = newTree();
    const a = addMove(tree, tree.root, 'e4');
    addMove(tree, tree.root, 'd4');
    if (a.ok) addMove(tree, a.id, 'e5');
    expect(videoGame(tree, info).moves.map((m) => m.san)).toEqual(['e4', 'e5']);
  });

  it('every move follows the one before without a gap, and a slip stays longer', () => {
    const g = videoGame(scholar(), info);
    const shots = videoShots(g, all);
    expect(shots.map((s) => [s.kind, s.ply])).toEqual([['open', 0], ['move', 1], ['move', 2], ['move', 3], ['move', 4], ['move', 5], ['move', 6], ['move', 7], ['close', 7]]);
    shots.reduce((at, s) => (expect(s.at).toBeCloseTo(at), s.at + s.length), 0);
    expect(shots[6]!.length).toBeGreaterThan(shots[5]!.length + 1);
    // without the labels there is nothing to read
    expect(videoShots(g, { ...all, labels: false })[6]!.length).toBeCloseTo(shots[5]!.length);
    const lengths = (['fast', 'normal', 'slow'] as const).map((pace) => videoLength(videoShots(g, { ...all, pace })));
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    expect(lengthText(videoLength(shots))).toMatch(/^0:1\d$/);
  });

  it('a part of the game: from one move to another', () => {
    const shots = videoShots(videoGame(scholar(), info), { ...all, from: 3, to: 5 });
    expect(shots.map((s) => [s.kind, s.ply])).toEqual([['open', 2], ['move', 3], ['move', 4], ['move', 5], ['close', 5]]);
    // a range the wrong way round, or past the end, still shows something
    expect(videoShots(videoGame(scholar(), info), { ...all, from: 90, to: 2 }).map((s) => s.kind)).toEqual(['open', 'move', 'close']);
  });

  it('the highlights: the key moments, the finest moves and the last, each with the move before and after', () => {
    const tree = scholar();
    let id = tree.root;
    while (tree.nodes[id]!.children[0]) id = tree.nodes[id]!.children[0]!;
    const g = videoGame(tree, info);
    expect(highlights(g)).toEqual([3, 6, 7]);
    const long = { ...g, moves: Array.from({ length: 60 }, (_, i) => ({ ...g.moves[i % 6]!, ply: i + 1, label: undefined })), moments: [10, 11, 40] };
    const shots = videoShots(long, { ...all, moves: 'highlights', to: 60 });
    expect(shots.filter((s) => s.kind === 'move').map((s) => s.ply)).toEqual([9, 10, 11, 12, 39, 40, 41, 59, 60]);
    expect(shots.filter((s) => s.kind === 'jump').map((s) => s.ply)).toEqual([38, 58]);
    expect(hasHighlights(g)).toBe(true);
    expect(hasHighlights({ ...long, moments: [] })).toBe(false);
    // nothing to pick from in the part chosen: all of it
    expect(videoShots(long, { ...all, moves: 'highlights', from: 20, to: 22 }).filter((s) => s.kind === 'move').length).toBe(3);
  });

  it('the words under the board', () => {
    const g = videoGame(scholar(), info);
    const shots = videoShots(g, all);
    const words = (i: number, o = all) => videoCaption(g, shots[i]!, o);
    expect(words(0)).toEqual({ title: 'You against Pawnstar', text: '4 moves' });
    expect(words(0, { ...all, names: false }).title).toBe('White against Black');
    expect(words(6)).toEqual({ title: '3... Nf6  Blunder', text: 'It allows checkmate in one. g6 was best.', label: 'blunder' });
    expect(words(6, { ...all, labels: false })).toEqual({ title: '3... Nf6', text: '' });
    expect(words(8)).toEqual({ title: 'White won by checkmate', text: '1–0' });
    expect(videoCaption({ ...g, result: '1/2-1/2' }, shots[8]!, all)).toEqual({ title: 'A draw', text: '½–½' });
  });

  it('the music is as long as it is asked to be, is the same each time, and every note can be heard', () => {
    for (const seconds of [4, 61.3]) {
      const notes = videoMusic(seconds);
      expect(notes).toEqual(videoMusic(seconds));
      expect(Math.max(...notes.map((n) => n.at + n.length))).toBeLessThanOrEqual(seconds + 1e-9);
      expect(Math.max(...notes.map((n) => n.at))).toBeGreaterThan(seconds - 2);
      for (const n of notes) expect(n.hz > 60 && n.hz < 2000 && n.level > 0 && n.level <= 1 && n.length > 0).toBe(true);
    }
    expect(tune('win').length).toBeGreaterThan(0);
  });
});
