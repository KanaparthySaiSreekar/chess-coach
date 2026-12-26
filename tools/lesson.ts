// Writing lessons and model games (PLAN WP 9.1, 9.2, 9.4, 9.8; the author-lesson skill, COACH §8).
//
//   node tools/lesson.ts find <theme> <from> <to> [count]    puzzles of a theme in the local Lichess database, with their
//        [--also theme,theme] [--not theme,theme]            position and moves, to build an example from (popular ones first)
//   node tools/lesson.ts facts "<FEN or start>" ["<moves>"]  the facts a sentence may state about each position of a line
//        [--as white|black]                                  (whose side the words are on; the side that starts by default),
//                                                            and what the engine thinks of every move. "@<file>": many at once,
//                                                            one "<FEN> | <moves>" a line
//   node tools/lesson.ts check [id …]                        every gate over content/lessons.json and content/model-games.json,
//                                                            or just these entries; what failed and why. Nothing is stored
//
// --cache <file>: keep the engine's answers in a file, so checking again while writing is quick.
// The words are written from the facts only: V3 checks them like a live coach message. Engine work: run it
// on mains power. The app gates the files again by itself when it starts.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { START_FEN, compileLadder, parsePosition, positionsOf, type ConceptLadderFile, type EndgameFile } from '@chess-coach/core';
import { config } from '../packages/server/src/config.ts';
import { ContentService } from '../packages/server/src/content.ts';
import { PuzzleDb } from '../packages/server/src/datasets/puzzle-db.ts';
import { Db } from '../packages/server/src/db.ts';
import { EngineService } from '../packages/server/src/engine/service.ts';
import { FactService } from '../packages/server/src/facts-service.ts';
import { LessonPack } from '../packages/server/src/lesson-pack.ts';
import { OpeningBook } from '../packages/server/src/openings.ts';
import { puzzleFromDb } from '../packages/server/src/puzzles.ts';
import { Settings } from '../packages/server/src/settings.ts';

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i < 0 ? undefined : argv.splice(i, 2)[1];
};
const also = option('--also')?.split(',') ?? [];
const not = option('--not')?.split(',') ?? [];
const as = option('--as');
// the engine's answers, kept between runs while a lesson is being written (same engine and budget, same answer)
const cache = option('--cache');
const [command, ...rest] = argv;
const usage = (): never => {
  console.error('usage: node tools/lesson.ts find <theme> <from> <to> [count] [--also a,b] [--not a,b] | facts "<FEN or start>" ["<moves>"] [--as white|black] | check [id …]');
  process.exit(1);
};

if (command === 'find') {
  const [theme, from, to, count] = rest;
  if (!theme || !from || !to) usage();
  const puzzles = PuzzleDb.open(path.join(config.dataDir, 'datasets', 'puzzles', 'puzzles.sqlite'));
  if (!puzzles) {
    console.error('the puzzle database is not installed: npm run content:install -- puzzles');
    process.exit(1);
  }
  const lo = Number(from);
  const hi = Number(to);
  const found = puzzles
    .near({ theme: theme!, rating: (lo + hi) / 2, count: 600, minPopularity: 90 })
    .filter((p) => p.rating >= lo && p.rating <= hi && also.every((t) => p.themes.includes(t)) && !not.some((t) => p.themes.includes(t)))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, Number(count ?? 10));
  for (const p of found) {
    const z = puzzleFromDb(p);
    if (!z) continue;
    const start = positionsOf(z.fen, [z.setup!]);
    if (start.ok) console.log(`${p.id}  ${p.rating}  played ${p.plays}  ${p.themes.join(' ')}\n   ${start.fens[1]}\n   after ${z.setup}: ${z.solution.join(' ')}`);
  }
  puzzles.close();
  process.exit(0);
}
if (command !== 'facts' && command !== 'check') usage();

// the gates on Stockfish alone, with a database of their own: a report depends only on the files and the settings
const db = new Db(cache ?? ':memory:');
const settings = new Settings(db);
const engine = new EngineService({ path: config.stockfish, syzygyPath: config.syzygy, quickWorkers: 2, analysisWorkers: 6, expectedBench: config.expectedBench, cache: db.engineCache });
await engine.verify();
const facts = new FactService(engine, { nodes: settings.get<number>('engine.quickNodes'), verdictNodes: settings.get<number>('engine.verdictNodes') });
const book = OpeningBook.load(config.openingsDir);
facts.book = (fen) => book.at(fen);
facts.useCloud = false;
const ladder = compileLadder(JSON.parse(readFileSync(config.ladderFile, 'utf8')) as ConceptLadderFile);
const nodes = () => settings.get<number>('content.gateNodes');
const content = new ContentService({ db, engine, facts, ladder, dataDir: config.dataDir, dbFile: ':memory:', options: () => ({ nodes: nodes(), vocabulary: 'core', autoApprove: true }) });
const file = (name: string) => path.join(config.repoRoot, 'content', name);
const pack = new LessonPack({
  db,
  engine,
  facts,
  content,
  ladder,
  vocabulary: () => 'core',
  nodes,
  autoApprove: () => true,
  lessonsFile: file('lessons.json'),
  gamesFile: file('model-games.json'),
  endgameTopics: () => (JSON.parse(readFileSync(file('endgames.json'), 'utf8')) as EndgameFile).topics.map((t) => t.id),
});

let failed = 0;
if (command === 'facts') {
  const jobs = rest[0]?.startsWith('@')
    ? readFileSync(rest[0].slice(1), 'utf8')
        .split(/\r?\n/)
        .filter((x) => x.trim())
        .map((x) => x.split('|').map((y) => y.trim()))
    : [[rest[0] ?? '', rest[1] ?? '']];
  for (const [where, text] of jobs) {
    const fen = where === 'start' ? START_FEN : (where ?? '');
    const pos = parsePosition(fen);
    const moves = (text ?? '')
      .split(/\s+/)
      .map((m) => m.replace(/^\d+\.+/, ''))
      .filter(Boolean);
    const line = pos ? positionsOf(fen, moves) : null;
    if (!pos || !line?.ok) {
      console.log(`\n######## ${where} | ${text}\n   ${line && !line.ok ? `move ${line.at + 1} (${moves[line.at]}) is not legal` : 'not a legal position'}`);
      failed++;
      continue;
    }
    console.log(`\n######## ${where} | ${text}`);
    const you = as === 'white' || as === 'black' ? as : pos.turn;
    // the positions side by side (the engine has several workers), printed in order
    const parts = await Promise.all(
      line.fens.map(async (at, i) => {
        const out = [`== ${i ? `after ${line.sans[i - 1]}` : 'the first position'}   ${at}`];
        for (const f of await pack.factsFor({ fen: at, you, before: i ? { fen: line.fens[i - 1]!, san: line.sans[i - 1]! } : undefined })) out.push(`   ${f.type}: ${f.text}`);
        const next = line.sans[i];
        if (next) out.push(`   → ${next} gives up ${(await pack.drop(at, next, you)).toFixed(1)} points`);
        return out;
      }),
    );
    console.log(parts.flat().join('\n'));
  }
} else {
  const lessons = pack.lessons();
  const games = pack.games();
  const unknown = rest.filter((id) => ![...lessons, ...games].some((x) => x.id === id));
  if (unknown.length) {
    console.error(`no such lesson or model game: ${unknown.join(', ')}`);
    process.exit(1);
  }
  const wanted = (id: string) => !rest.length || rest.includes(id);
  const report = (id: string, item: { status: string; gates: { gate: string; result: string; detail?: string }[] }) => {
    const bad = item.gates.filter((g) => g.result === 'fail');
    if (bad.length) failed++;
    console.log(`${bad.length ? 'FAILED' : 'passed'}  ${id}`);
    for (const g of bad) for (const d of (g.detail ?? '').split(' · ')) console.log(`   ${g.gate}  ${d}`);
  };
  // a few at a time: one entry asks its questions one after another and leaves most of the engine's workers idle
  const jobs = [
    ...lessons.map((l, i) => async () => wanted(l.id) && report(l.id, (await pack.gateLesson(l, i, lessons)).item)),
    ...games.map((g, i) => async () => wanted(g.id) && report(g.id, (await pack.gateGame(g, i)).item)),
  ];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await job();
    }),
  );
}
await engine.stop();
db.close();
process.exit(failed ? 1 : 0);
