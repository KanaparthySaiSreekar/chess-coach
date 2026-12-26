import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { START_FEN, anyToMove, compileLadder, describeMove, parsePosition, problemPuzzle, suggest, unguarded, type ConceptLadderFile, type ContentItem, type Lesson, type LessonProblem, type ModelGame } from '@chess-coach/core';
import { config } from '../src/config.ts';
import { ContentService } from '../src/content.ts';
import { PuzzleDb, installPuzzles } from '../src/datasets/puzzle-db.ts';
import { Db } from '../src/db.ts';
import type { EngineService } from '../src/engine/service.ts';
import type { FactService } from '../src/facts-service.ts';
import { problemKey } from '../src/lesson-pack.ts';
import { LessonTrainer, type LessonEvent } from '../src/lessons.ts';
import { PuzzleController, loadPuzzleWords } from '../src/puzzles.ts';
import { VisionService } from '../src/vision.ts';

// PLAN WP 9.1, 9.4, 9.5: a lesson and a model game gone through from start to finish, and a round of
// board vision, on the fixed sample of the Lichess database. No engine: what is live here was put there.
const here = path.dirname(fileURLToPath(import.meta.url));
type Row = { id: string; fen: string; moves: string[]; rating: number; themes: string[] };
const sample = JSON.parse(readFileSync(path.join(here, '..', '..', 'core', 'test', 'fixtures', 'puzzles', 'sample.json'), 'utf8')) as { pool: Row[]; tagged: Record<string, Row[]> };

const problem: LessonProblem = { fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', solution: ['Rd8#'], ask: 'Their king has no way out. How do you use that?', explanation: 'The king cannot step up.' };
const free: LessonProblem = { fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', solution: ['Bc4'], accepted: ['Bb5'], free: true, ask: 'Bring a bishop out.', explanation: 'A new piece is out.' };
const LESSON: Lesson = {
  id: 'back-rank',
  band: '400–700',
  title: 'The back rank',
  about: 'A king with no way out.',
  motif: 'backRankMate',
  steps: [
    { kind: 'worked_example', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', line: ['Rd8#'], words: ['Look at the three pawns.', '{m:Rd8#} is checkmate.'], assert: [{ is: 'checkmate' }] },
    { kind: 'matching_problem', problems: [problem, free] },
    { kind: 'theme_set', from: { themes: ['backRankMate'], rating: [400, 1200], count: 2 } },
    { kind: 'mixed_set', from: { themes: ['backRankMate', 'fork'], rating: [400, 1200], count: 1 } },
  ],
};
const ENDING: Lesson = {
  id: 'queen-mate',
  band: '400–700',
  title: 'The queen mate',
  about: 'Queen and king.',
  needs: ['back-rank'],
  steps: [LESSON.steps[0]!, { kind: 'matching_problem', problems: [problem] }, { kind: 'endgame', topic: 'queen_mate', solve: 1 }],
};
const GAME: ModelGame = { id: 'fool', band: '400–700', title: 'The shortest game', white: 'A', black: 'B', year: 1900, about: 'Two pawn moves too many.', moves: ['f3', 'e5', 'g4', 'Qh4#'], words: ['One.', 'Two.', 'Three.', 'Checkmate.'], guess: [3] };

describe('the Lessons tab, on the server', () => {
  let dir: string;
  let puzzleDb: PuzzleDb;
  let db: Db;
  let t: LessonTrainer;
  let events: LessonEvent[];
  let installed = true;
  let guess = true;
  let refuse: (fen: string) => boolean = () => false;
  const guard = (fens: string[]) => (fens.some((f) => refuse(f)) ? 'That position is from a game you are still playing.' : null);

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cc-lessons-'));
    const rows = new Map<string, Row>();
    for (const r of [...sample.pool, ...Object.values(sample.tagged).flat()]) rows.set(r.id, r);
    const csv = ['PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags', ...[...rows.values()].map((r) => [r.id, r.fen, r.moves.join(' '), r.rating, 80, 90, 500, r.themes.join(' '), 'https://lichess.org/x', ''].join(','))].join('\n');
    writeFileSync(path.join(dir, 'sample.csv'), csv);
    installPuzzles(path.join(dir, 'sample.csv'), path.join(dir, 'puzzles.sqlite'));
    puzzleDb = PuzzleDb.open(path.join(dir, 'puzzles.sqlite'))!;
  });
  afterAll(() => {
    puzzleDb.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const live = (type: string, body: object): ContentItem<object> => ({ type, status: 'live', source: 'file:x', licence: 'project', level: '400–700', gates: [], body }) as unknown as ContentItem<object>;
  const idOf = (type: string, key: string) => db.contentKeys(type).find((k) => k.key === key)!.id;
  const open = (id: string, again = false) => t.open(idOf('lesson', `lesson:${id}`), again);
  const play = (san: string) => {
    const pos = parsePosition(t.view.fen)!;
    const m = describeMove(pos, anyToMove(pos, san)!);
    t.move(m.from, m.to, m.promotion);
  };
  /** Play the drawn puzzle's own solution to its end. */
  const solve = () => {
    for (let i = 0; i < 6 && t.view.phase === 'solve'; i++) {
      const d = t.player.drillState()!;
      const pos = parsePosition(t.view.fen)!;
      const next = d.solution.find((s, k) => k % 2 === 0 && k >= t.view.moves.length - (d.solution.length ? t.view.moves.length % 2 : 0) && anyToMove(pos, s)) ?? d.solution.find((s, k) => k % 2 === 0 && anyToMove(pos, s))!;
      play(next);
    }
  };

  beforeEach(() => {
    db?.close();
    db = new Db(':memory:');
    installed = true;
    guess = true;
    refuse = () => false;
    events = [];
    const ladder = compileLadder(JSON.parse(readFileSync(config.ladderFile, 'utf8')) as ConceptLadderFile);
    const content = new ContentService({ db, engine: {} as EngineService, facts: {} as FactService, ladder, dataDir: dir, dbFile: ':memory:', options: () => ({ nodes: 0, vocabulary: 'core', autoApprove: true }) });
    for (const [order, l] of [LESSON, ENDING].entries()) {
      for (const [n, s] of l.steps.entries()) if ('problems' in s) for (const [i, p] of (s.problems ?? []).entries()) db.saveContent(problemKey(l.id, n, i), live('lesson_problem', { ...problemPuzzle(p, l.motif), free: p.free, ask: p.ask }) as never);
      db.saveContent(`lesson:${l.id}`, live('lesson', { ...l, order, fen: LESSON.steps[0]!.kind === 'worked_example' ? LESSON.steps[0]!.fen : '' }) as never);
    }
    db.saveContent('model_game:fool', live('model_game', { ...GAME, order: 0, fen: START_FEN }) as never);
    db.saveContent('endgame:qm', live('endgame', { id: 'qm', topic: 'queen_mate', name: 'In the corner', fen: 'k7/8/1K6/2Q5/8/8/8/8 w - - 0 1', goal: 'mate' }) as never);
    const nothing = { value: null, recent: null, before: null, trend: null, games: 0 };
    t = new LessonTrainer({
      db,
      content,
      puzzleDb: () => (installed ? puzzleDb : null),
      player: (hooks) =>
        new PuzzleController({
          db,
          facts: { checkMove: async () => ({ legal: false, reason: '', legalMoves: [] }) } as unknown as FactService,
          words: loadPuzzleWords(path.join(config.repoRoot, 'coach', 'templates', 'puzzle.json')),
          maxMisses: () => 2,
          guard,
          startLevel: () => 900,
          noDelay: true,
          ...hooks,
        }),
      level: () => 900,
      curriculum: (lessons, done) => ({
        bands: [{ band: '400–700', name: 'First', moveOn: [] }, { band: '700–1000', name: 'Then', moveOn: [] }],
        suggestion: suggest(lessons, { profile: { games: 0, blunders: nothing, hungPieces: nothing, openingLosses: nothing, conversion: nothing, steps: [], band: null }, motif: () => undefined, mates: () => [], done }),
      }),
      guard,
      guess: () => guess,
      onChange: () => {},
      onEvent: (e) => events.push(e),
      random: () => 0,
    });
  });

  it('lists the path in order, with what to do next; a band with nothing in it is left out', () => {
    t.refresh();
    expect(t.view).toMatchObject({ status: 'idle', ready: 2, suggestion: { text: 'Start here: "The back rank".', id: idOf('lesson', 'lesson:back-rank') } });
    expect(t.view.bands).toHaveLength(1);
    expect(t.view.bands[0]!.lessons.map((l) => [l.title, l.done, l.suggested])).toEqual([
      ['The back rank', false, true],
      ['The queen mate', false, false],
    ]);
    expect(t.view.games).toMatchObject([{ title: 'The shortest game', players: 'A – B, 1900', moves: 2, done: false }]);
    expect(t.coachState()).toBeNull();
  });

  it('a lesson from start to finish: watched, tried, practised, mixed', async () => {
    expect(await open('back-rank')).toEqual({ ok: true });
    expect(t.view).toMatchObject({ kind: 'lesson', phase: 'watch', at: 0, total: 1, words: 'Look at the three pawns.', yourTurn: false, canGoOn: true });
    await t.next();
    expect(t.view).toMatchObject({ phase: 'watch', at: 1, words: 'Rd8# is checkmate.', moves: [{ san: 'Rd8#', by: 'white' }] });
    t.back();
    expect(t.view).toMatchObject({ at: 0, moves: [] });
    await t.next();
    await t.next();

    // the matching problem, in the lesson's own words; the board is the owner's, and the answer is kept from the coach's words
    expect(t.view).toMatchObject({ phase: 'solve', step: 1, at: 1, total: 2, task: problem.ask, yourTurn: true, canGoOn: false });
    expect(t.coachState()).toMatchObject({ solving: true, hidden: ['Rd8#'], hiddenIdeas: [], what: 'lesson' });
    await t.next(); // nothing to go on to before it is solved
    expect(t.view).toMatchObject({ phase: 'solve', at: 1 });
    play('Rd7');
    expect(t.view).toMatchObject({ phase: 'solve', misses: 1 });
    play('Rd8#');
    expect(t.view).toMatchObject({ phase: 'right', canGoOn: true });
    expect(t.coachState()!.hidden).toEqual([]);

    // several moves carry the idea: another one is not called wrong, and each listed one is right
    await t.next();
    expect(t.view).toMatchObject({ phase: 'solve', at: 2, task: 'Bring a bishop out.' });
    play('a3');
    expect(t.view.feedback).toEqual({ tone: 'wrong', text: 'A legal move, but not the kind this lesson is after. Look again.' });
    play('Bb5');
    expect(t.view.phase).toBe('right');

    // the set on the theme comes from the puzzle database, and no puzzle twice
    await t.next();
    expect(t.view).toMatchObject({ phase: 'solve', step: 2, at: 1, total: 2 });
    const first = t.view.go!.id;
    solve();
    expect(t.view.phase).toBe('right');
    await t.next();
    expect(t.view.at).toBe(2);
    expect(t.view.go!.id).not.toBe(first);
    t.answer();
    expect(t.view).toMatchObject({ phase: 'shown', canGoOn: true });

    // the mixed set hides its idea, from the coach's words too
    await t.next();
    expect(t.view).toMatchObject({ phase: 'solve', step: 3 });
    expect(t.view.themes).toBeUndefined();
    expect(t.coachState()!.hiddenIdeas.length).toBeGreaterThan(0);
    solve();
    await t.next();

    // done: Rd8# and the bishop's move were not found at the first try, one puzzle was shown
    expect(t.view).toMatchObject({ status: 'over', phase: 'finished', result: { alone: 2, total: 5 }, canGoOn: false });
    expect(events).toEqual([{ kind: 'lesson_done', what: 'lesson', title: 'The back rank', about: 'A king with no way out.', alone: 2, total: 5 }]);
    expect(t.view.bands[0]!.lessons[0]).toMatchObject({ done: true, started: false });
    expect(t.view.suggestion).toMatchObject({ text: 'Next: "The queen mate".' });
    expect(JSON.parse(db.recentEvents('lesson', 1)[0]!.data)).toMatchObject({ what: 'lesson', alone: 2, total: 5, again: false });
  });

  it('keeps the place in a lesson, and lets the owner go to any step', async () => {
    await open('back-rank');
    await t.goTo(2);
    expect(t.view).toMatchObject({ step: 2, phase: 'solve' });
    t.close();
    expect(t.view).toMatchObject({ status: 'idle' });
    expect(t.view.bands[0]!.lessons[0]).toMatchObject({ started: true, done: false });
    await open('back-rank');
    expect(t.view.step).toBe(2);
    await open('back-rank', true);
    expect(t.view).toMatchObject({ step: 0, phase: 'watch' });
    await t.goTo(9);
    expect(t.view.step).toBe(0);
  });

  it('says so when a set has no puzzles to give, and the lesson goes on', async () => {
    installed = false;
    await open('back-rank');
    await t.goTo(2);
    expect(t.view).toMatchObject({ phase: 'missing', canGoOn: true });
    expect(t.view.feedback!.text).toContain('npm run content:install -- puzzles');
    await t.next();
    expect(t.view.step).toBe(3);
  });

  it('an ending is played out on the Endgames tab: the lesson waits for the goal', async () => {
    await open('queen-mate');
    await t.goTo(2);
    expect(t.view).toMatchObject({ phase: 'endgame', solve: 1, canGoOn: false, endgames: [{ name: 'In the corner', solved: false }] });
    await t.next();
    expect(t.view.phase).toBe('endgame');
    db.addAttempt({ contentId: idOf('endgame', 'endgame:qm'), result: 'solved', hints: 0, misses: 0, ms: 1000, again: false });
    t.refresh();
    expect(t.view).toMatchObject({ canGoOn: true, endgames: [{ solved: true }] });
    await t.next();
    expect(t.view.phase).toBe('finished');
  });

  it('a model game: a sentence a move, and the marked move asked for', async () => {
    expect(await t.open(idOf('model_game', 'model_game:fool'))).toEqual({ ok: true });
    expect(t.view).toMatchObject({ kind: 'game', phase: 'watch', at: 0, total: 4, you: 'black', words: 'Two pawn moves too many.' });
    for (const words of ['One.', 'Two.', 'Three.']) {
      await t.next();
      expect(t.view.words).toBe(words);
    }
    await t.next();
    expect(t.view).toMatchObject({ phase: 'solve', yourTurn: true, task: 'Black to move. What would you play?' });
    expect(t.coachState()).toMatchObject({ solving: true, hidden: ['Qh4#'], what: 'game' });
    play('d6');
    expect(t.view).toMatchObject({ phase: 'solve', misses: 1, feedback: { tone: 'wrong', text: 'd6 is not what was played here. Look for another move.' } });
    t.hint();
    expect(t.view.feedback!.text).toBe('It is a move of the queen on d8.');
    play('Qh4#');
    expect(t.view).toMatchObject({ phase: 'watch', at: 4, words: 'Checkmate.', feedback: { tone: 'good' } });
    await t.next();
    expect(t.view).toMatchObject({ phase: 'finished', result: { alone: 0, total: 1 } });
    expect(t.view.games[0]!.done).toBe(true);
  });

  it('with guessing off, a model game is only watched', async () => {
    guess = false;
    await t.open(idOf('model_game', 'model_game:fool'));
    for (let i = 0; i < 4; i++) await t.next();
    expect(t.view).toMatchObject({ phase: 'watch', at: 4 });
  });

  it('fair play: a position of a game still being played is refused', async () => {
    refuse = (fen) => fen.startsWith('6k1/5ppp/');
    expect(await open('back-rank')).toEqual({ ok: false, reason: 'That position is from a game you are still playing.' });
    expect(t.view.status).toBe('idle');
    // what is not live is never opened
    db.setContentStatus(idOf('lesson', 'lesson:queen-mate'), 'quarantined');
    expect((await open('queen-mate')).ok).toBe(false);
  });

  describe('board vision (I5, F7)', () => {
    const vision = () => new VisionService({ db, puzzleDb: () => (installed ? puzzleDb : null), level: () => 900, guard, onChange: () => {} });

    it('a round is kept once, and only as the page was given it', () => {
      const v = vision();
      v.start('find');
      const id = v.view().round!.id;
      v.done(id + 1, 20, 20, 30_000);
      expect(v.view().round).toBeDefined();
      v.done(id, 18, 20, 30_000);
      v.done(id, 20, 20, 1);
      expect(v.view()).toMatchObject({ round: undefined });
      expect(v.view().history.find((h) => h.drill === 'find')).toMatchObject({ rounds: 1, best: { right: 18, asked: 20, ms: 30_000 } });
      // a count that cannot be is not kept
      v.start('find');
      v.done(v.view().round!.id, 25, 20, 1000);
      expect(v.view().history.find((h) => h.drill === 'find')!.rounds).toBe(1);
    });

    it('takes its positions from real games, never one of a game still being played', () => {
      const v = vision();
      v.start('unguarded');
      const items = v.view().round!.items!;
      expect(items.length).toBeGreaterThan(0);
      for (const i of items) {
        const n = unguarded(i.fen, i.you === 'white' ? 'black' : 'white').length;
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(4);
      }
      v.start('twobytwo');
      for (const i of v.view().round!.items!) expect(i).toMatchObject({ line: [expect.any(String), expect.any(String)], mate: expect.stringContaining('#') });
      refuse = () => true;
      v.start('twobytwo');
      expect(v.view().round).toBeUndefined();
      refuse = () => false;
      installed = false;
      v.start('unguarded');
      expect(v.view()).toMatchObject({ round: undefined, problem: expect.stringContaining('content:install') });
    });
  });
});
