import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLadder, type ConceptLadderFile, type ContentItem, type EndgameFile, type Lesson, type LessonFile, type ModelGame, type ModelGameFile } from '@chess-coach/core';
import { config } from '../src/config.ts';
import { ContentDesk } from '../src/content-desk.ts';
import { ContentService } from '../src/content.ts';
import { Db } from '../src/db.ts';
import { EngineService } from '../src/engine/service.ts';
import { FactService } from '../src/facts-service.ts';
import { LessonPack, problemKey } from '../src/lesson-pack.ts';

// PLAN WP 9.1, 9.2, 9.4, 9.8: the lessons and the model games that ship pass every gate, and a lesson
// with a false assertion, an unbacked sentence or a word kept for later is quarantined. Real Stockfish.
const read = <T>(file: string) => JSON.parse(readFileSync(path.join(config.repoRoot, 'content', file), 'utf8')) as T;

describe('the lesson pack', () => {
  let engine: EngineService;
  beforeAll(async () => {
    engine = new EngineService({ path: config.stockfish, syzygyPath: config.syzygy, quickWorkers: 2, analysisWorkers: 6, expectedBench: config.expectedBench });
    await engine.verify();
  });
  afterAll(async () => {
    await engine?.stop();
  });

  const packFor = (db: Db, lessons: Lesson[], games: ModelGame[], over: { vocabulary?: 'beginner' | 'core'; approve?: boolean } = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lessons-'));
    writeFileSync(path.join(dir, 'lessons.json'), JSON.stringify({ lessons }));
    writeFileSync(path.join(dir, 'games.json'), JSON.stringify({ games }));
    const facts = new FactService(engine, { nodes: 300_000, verdictNodes: 1_000_000 });
    facts.useCloud = false;
    const ladder = compileLadder(JSON.parse(readFileSync(config.ladderFile, 'utf8')) as ConceptLadderFile);
    const vocabulary = () => over.vocabulary ?? ('beginner' as const);
    const content = new ContentService({ db, engine, facts, ladder, dataDir: dir, dbFile: ':memory:', options: () => ({ nodes: 1_000_000, vocabulary: vocabulary(), autoApprove: true }) });
    return new LessonPack({
      db,
      engine,
      facts,
      content,
      ladder,
      vocabulary,
      nodes: () => 1_000_000,
      autoApprove: () => over.approve ?? true,
      lessonsFile: path.join(dir, 'lessons.json'),
      gamesFile: path.join(dir, 'games.json'),
      endgameTopics: () => read<EndgameFile>('endgames.json').topics.map((t) => t.id),
    });
  };
  const stored = (db: Db, key: string) => db.getContent(db.contentKeys(key.split(':')[0]!).find((k) => k.key === key)!.id) as unknown as ContentItem<object>;
  const failed = (db: Db, key: string) => stored(db, key).gates.filter((g) => g.result === 'fail').map((g) => `${g.gate}: ${g.detail}`);

  // the whole pack, a few entries at a time: one after another leaves most of the engine idle
  it('every lesson and every model game that ships passes every gate', async () => {
    const db = new Db(':memory:');
    const lessons = read<LessonFile>('lessons.json').lessons;
    const games = read<ModelGameFile>('model-games.json').games;
    const pack = packFor(db, lessons, games);
    const report: string[] = [];
    const jobs = [...lessons.map((l, i) => async () => ({ id: l.id, item: (await pack.gateLesson(l, i, lessons)).item })), ...games.map((g, i) => async () => ({ id: g.id, item: (await pack.gateGame(g, i)).item }))];
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        for (let job = jobs.shift(); job; job = jobs.shift()) {
          const { id, item } = await job();
          for (const g of item.gates) if (g.result !== 'pass') report.push(`${id} ${g.gate}: ${g.detail}`);
          if (item.status !== 'live') report.push(`${id}: ${item.status}`);
        }
      }),
    );
    expect(report).toEqual([]);
    db.close();
  }, 900_000);

  const mate: Lesson = {
    id: 'mate',
    band: '400–700',
    title: 'Mate',
    about: 'A king with no way out.',
    motif: 'backRankMate',
    steps: [
      { kind: 'worked_example', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', line: ['Rd8#'], words: ['Their king stands behind three of its own pawns.', '{m:Rd8#} is checkmate.'], assert: [{ is: 'checkmate' }] },
      { kind: 'matching_problem', problems: [{ fen: '3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1', solution: ['Rd1#'], ask: 'Their king has no way out. How do you use that?', explanation: '{m:Rd1#} is checkmate.' }] },
      { kind: 'theme_set', from: { themes: ['backRankMate'], rating: [400, 800], count: 3 } },
      { kind: 'mixed_set', from: { themes: ['backRankMate', 'fork'], rating: [400, 800], count: 3 } },
    ],
  };
  const example = (l: Lesson, over: object): Lesson => ({ ...l, steps: [{ ...l.steps[0]!, ...over } as Lesson['steps'][number], ...l.steps.slice(1)] });

  it('a false assertion, a bad move, an unbacked sentence or a word kept for later puts a lesson in quarantine, with the reason', async () => {
    const db = new Db(':memory:');
    const lessons = [
      mate,
      example({ ...mate, id: 'false-draw' }, { assert: [{ is: 'draw', at: 0 }] }),
      example({ ...mate, id: 'bad-move' }, { line: ['Rd7'], words: ['Look.', 'The rook goes up.'], assert: [{ is: 'sound' }] }),
      example({ ...mate, id: 'no-fork' }, { words: ['There is a fork here.', '{m:Rd8#} is checkmate.'] }),
      example({ ...mate, id: 'hard-word' }, { words: ['Use the outpost and the minority attack.', '{m:Rd8#} is checkmate.'] }),
      { ...mate, id: 'two-answers', steps: [mate.steps[0]!, { kind: 'matching_problem' as const, problems: [{ fen: '6k1/5ppp/8/3q4/2P1P3/8/5PPP/6K1 w - - 0 1', solution: ['cxd5'], ask: 'What can you take?', explanation: '{m:cxd5} takes the queen.' }] }, ...mate.steps.slice(2)] },
    ];
    const r = await packFor(db, lessons, []).sync();
    expect(r).toMatchObject({ checked: 6, live: 1, quarantined: 5 });
    expect(stored(db, 'lesson:mate').status).toBe('live');
    expect(stored(db, problemKey('mate', 1, 0)).status).toBe('live');
    expect(failed(db, 'lesson:false-draw')).toEqual([expect.stringContaining('V2: step 1: it is called a draw')]);
    expect(failed(db, 'lesson:bad-move')).toEqual([expect.stringContaining('V2: step 1: Rd7 is not a sound move')]);
    expect(failed(db, 'lesson:no-fork')).toEqual([expect.stringContaining('fork')]);
    expect(failed(db, 'lesson:hard-word')).toEqual([expect.stringMatching(/^V3: .*(outpost|minority)/)]);
    expect(failed(db, 'lesson:two-answers')).toEqual([expect.stringContaining('V2: step 2, problem 1: a second solution')]);
    db.close();
  }, 300_000);

  it('gates only what is new or changed, puts aside what left the file, and waits for the owner when they approve by hand', async () => {
    const db = new Db(':memory:');
    const game: ModelGame = { id: 'fool', band: '400–700', title: 'The shortest game', white: 'A', black: 'B', year: 1900, about: 'Two pawn moves too many.', moves: ['f3', 'e5', 'g4', 'Qh4#'], words: ['A pawn move at the side.', 'A pawn takes the centre.', 'One more pawn move at the side.', '{m:Qh4#} is checkmate.'], guess: [3] };
    expect(await packFor(db, [mate], [game], { approve: false }).sync()).toMatchObject({ checked: 2, live: 0, quarantined: 0 });
    expect([stored(db, 'lesson:mate').status, stored(db, 'model_game:fool').status, stored(db, problemKey('mate', 1, 0)).status]).toEqual(['machine-verified', 'machine-verified', 'machine-verified']);
    expect(await packFor(db, [mate], [game]).sync()).toMatchObject({ checked: 0, skipped: 2 });
    // the owner's yes to a lesson covers the problems written for it, and only the lesson is listed
    const desk = new ContentDesk(db);
    expect(desk.view()).toMatchObject({ counts: { waiting: 2 } });
    expect(desk.view().items.map((i) => i.title).sort()).toEqual(['A lesson: Mate', 'A model game: The shortest game']);
    expect(desk.approve(db.contentKeys('lesson')[0]!.id)).toBe(true);
    expect([stored(db, 'lesson:mate').status, stored(db, problemKey('mate', 1, 0)).status]).toEqual(['live', 'live']);
    const changed = { ...mate, about: 'Another line about it.' };
    expect(await packFor(db, [changed], []).sync()).toMatchObject({ checked: 1, live: 1 });
    expect(stored(db, 'model_game:fool').status).toBe('draft');
    db.close();
  }, 300_000);
});
