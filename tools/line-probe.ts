// Probing lines against the book while a repertoire is chosen line by line (features D10, D15).
//
//   node tools/line-probe.ts table "<moves>" ["<moves>" …] [--level] [--strong] [--top N] [--refs <dir>]
//       the masters' games at the position after the moves: every move with its games and share
//       (--level: and what players at the owner's level play there; --strong: and the second book,
//       strong Lichess players from --strong-from (2000) up, rapid and classical, D124)
//   node tools/line-probe.ts lines <file> [--min 25] [--refs <dir>] [--strong]
//       every line of the file (one per row, the PGN way; "#" starts a comment) move by move with
//       its count of master games (and, with --strong, the strong players' where the masters' are under
//       the book rule: "(3/s235)"); the first move under the book rule is named
//   node tools/line-probe.ts outline <outline id> [--min 25] [--refs <dir>] [--strong]
//       the same for an outline in content/repertoires/: each chapter's moves and its picked lines (D125)
//
// --refs <dir>: a folder of reference PGNs (public studies, model games); every position they reach
// is indexed with the moves they play there, so each move shows how many references play it in that
// position (transpositions included), and a line says which of its moves no reference plays.
//
// The explorer's answers are kept in the app's database (D45), so a second probe asks nothing again.
// CHESS_COACH_DATA picks the data folder.

import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { parsePgn, startingPosition } from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { makeFen } from 'chessops/fen';
import type { Position } from 'chessops/chess';
import { EXPLORER_SPEEDS, START_FEN, buildProfile, levelBuckets, lineText, outlineSans, playLine, positionKey, type ReplySource } from '@chess-coach/core';
import { levelReplies, mastersBook, outlineFiles, strongBook } from '../packages/server/src/book.ts';
import { config } from '../packages/server/src/config.ts';
import { Db } from '../packages/server/src/db.ts';
import { LichessExplorer } from '../packages/server/src/explorer.ts';
import { realHttp } from '../packages/server/src/importers.ts';
import { Settings } from '../packages/server/src/settings.ts';

const args = process.argv.slice(2);
const withValue = new Set(['--top', '--min', '--refs', '--strong-from']);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const number = (name: string, d: number) => (option(name) ? Number(option(name)) : d);
const words = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && withValue.has(args[i - 1]!)));
const usage = () => {
  console.error('usage: node tools/line-probe.ts table "<moves>" … [--level] [--top N] | lines <file> | outline <id>   [--min 25] [--refs <dir>] [--strong] [--strong-from 2000]');
  process.exit(1);
};
if (!words[0]) usage();
if (!config.lichessToken()) {
  console.error("there is no Lichess token in .env: the masters' games cannot be asked for");
  process.exit(1);
}

// ------------------------------------------------------------------ the references

/** position key → move (SAN) → the references that play it there */
const refs = new Map<string, Map<string, Set<string>>>();
const refsDir = option('--refs');
if (refsDir) {
  const key = (pos: Position) => positionKey(makeFen(pos.toSetup()));
  for (const file of readdirSync(refsDir).filter((f) => f.endsWith('.pgn'))) {
    const name = file.replace(/\.pgn$/, '');
    for (const game of parsePgn(readFileSync(path.join(refsDir, file), 'utf8'))) {
      const start = startingPosition(game.headers);
      if (start.isErr) continue;
      const stack: { node: typeof game.moves; pos: Position }[] = [{ node: game.moves, pos: start.value }];
      while (stack.length) {
        const { node, pos } = stack.pop()!;
        for (const child of node.children) {
          const p = pos.clone();
          const move = parseSan(p, child.data.san);
          if (!move) continue;
          const k = key(p);
          const san = makeSanAndPlay(p, move);
          const at = refs.get(k) ?? new Map<string, Set<string>>();
          at.set(san, (at.get(san) ?? new Set()).add(name));
          refs.set(k, at);
          stack.push({ node: child, pos: p });
        }
      }
    }
  }
  console.log(`references: ${refs.size} positions from ${refsDir}`);
}
const refsFor = (fen: string, san: string) => refs.get(positionKey(fen))?.get(san)?.size ?? 0;

// ------------------------------------------------------------------ the book

const db = new Db(path.join(config.dataDir, 'chess-coach.sqlite'));
const settings = new Settings(db);
const explorer = new LichessExplorer({ db, http: realHttp, token: config.lichessToken });
const book = mastersBook(explorer);
const band = buildProfile(db.profileGames(['rapid', 'classical', 'daily', 'unknown'])).band;
const pick = settings.get<string>('explorer.ratings');
const ratings = pick === 'auto' ? levelBuckets(band?.about) : [Number(pick)];
const speeds = EXPLORER_SPEEDS[settings.get<'yours' | 'all'>('explorer.speeds')] ?? EXPLORER_SPEEDS.yours;
const level = levelReplies(explorer, () => ({ ratings, speeds }));
const minGames = number('--min', settings.get<number>('repertoire.bookMinGames'));
// --strong: the second book too (D124), strong Lichess players from this rating (rapid and classical)
const strongFrom = option('--strong-from') ? Number(option('--strong-from')) : Number(settings.get<string>('repertoire.strongFrom'));
const strong = flag('--strong') ? strongBook(explorer, () => strongFrom) : null;
const grounding = strong ? "master games or, where the masters hardly played, strong players' games" : 'master games';

const pct = (a: number, b: number) => (b ? `${((a * 100) / b).toFixed(1)}%` : '-');
const refCol = (fen: string, san: string) => (refsDir ? `  ${'*'.repeat(Math.min(refsFor(fen, san), 8))}` : '');

async function table(moves: string) {
  const sans = outlineSans(moves);
  const r = playLine(START_FEN, sans);
  if (!r.ok) {
    console.log(`illegal: ${r.move} (move ${r.at + 1} of ${moves})`);
    return;
  }
  const fen = r.fens.at(-1)!;
  const t = await book(fen);
  const top = number('--top', 12);
  console.log(`${lineText(START_FEN, sans) || 'the start'}: ${t?.games ?? 0} master games`);
  for (const m of (t?.moves ?? []).slice(0, top)) console.log(`  ${m.san.padEnd(7)} ${String(m.games).padStart(7)}  ${pct(m.games, t!.games).padStart(6)}${refCol(fen, m.san)}`);
  const extra = [...(refs.get(positionKey(fen))?.keys() ?? [])].filter((s) => !(t?.moves ?? []).slice(0, top).some((m) => m.san === s));
  if (extra.length) console.log(`  also in the references: ${extra.map((s) => `${s} (${refsFor(fen, s)})`).join(', ')}`);
  if (strong) {
    const s2 = await strong(fen);
    console.log(`  strong players (Lichess ${strongFrom}+, rapid and classical): ${s2?.games ?? 0} games`);
    for (const m of (s2?.moves ?? []).slice(0, top)) console.log(`    ${m.san.padEnd(7)} ${String(m.games).padStart(7)}  ${pct(m.games, s2!.games).padStart(6)}${refCol(fen, m.san)}`);
  }
  if (flag('--level')) {
    let l: ReplySource | null = null;
    try {
      l = await level(fen);
    } catch (e) {
      console.log(`  (your level: ${(e as Error).message})`);
    }
    if (l) {
      console.log(`  at your level (${ratings.join(', ')}): ${l.games} games`);
      for (const m of l.replies.slice(0, top)) console.log(`    ${m.san.padEnd(7)} ${String(m.games ?? '').padStart(7)}  ${m.share.toFixed(1).padStart(5)}%`);
    }
  }
}

async function probe(sans: string[], label: string) {
  const r = playLine(START_FEN, sans);
  if (!r.ok) {
    console.log(`✗ ${label}\n    illegal: ${r.move} (move ${r.at + 1} of the line)`);
    return false;
  }
  const out: string[] = [];
  const unreferenced: string[] = [];
  let first: string | null = null;
  for (let i = 0; i < sans.length; i++) {
    const t = await book(r.fens[i]!);
    const san = r.infos[i]!.san;
    const g = t?.moves.find((m) => m.san === san)?.games ?? 0;
    const g2 = strong && g < minGames ? ((await strong(r.fens[i]!))?.moves.find((m) => m.san === san)?.games ?? 0) : null;
    const num = i % 2 === 0 ? `${i / 2 + 1}.` : '';
    const named = `${i % 2 === 0 ? `${i / 2 + 1}.` : `${Math.ceil(i / 2)}...`}${san}`;
    const seen = refsDir ? refsFor(r.fens[i]!, san) : 1;
    if (!seen) unreferenced.push(named);
    out.push(`${num}${san}(${g}${g2 !== null ? `/s${g2}` : ''}${refsDir && seen ? '*' : ''})`);
    if (g < minGames && (g2 === null || g2 < minGames) && first === null) first = `${named} is in ${g} master games${g2 !== null ? ` and ${g2} strong players' games` : ''}`;
  }
  const end = await book(r.fens.at(-1)!);
  console.log(`${first ? '✗' : '✓'} ${label}${first ? `: ${first}` : ''}\n    ${out.join(' ')}  → ${end?.games ?? 0} games reach the end`);
  if (refsDir && unreferenced.length) console.log(`    in no reference: ${unreferenced.join(' ')}`);
  return !first;
}

try {
  if (words[0] === 'table') {
    for (const m of words.slice(1).length ? words.slice(1) : ['']) await table(m);
  } else if (words[0] === 'lines' && words[1]) {
    const rows = readFileSync(words[1], 'utf8').split(/\r?\n/).map((s) => s.replace(/#.*/, '').trim()).filter(Boolean);
    let ok = 0;
    for (const row of rows) if (await probe(outlineSans(row), row)) ok++;
    console.log(`\n${ok} of ${rows.length} lines: every move in at least ${minGames} ${grounding}`);
  } else if (words[0] === 'outline' && words[1]) {
    const entry = outlineFiles(path.join(config.repoRoot, 'content', 'repertoires')).find((o) => o.id === words[1]);
    if (!entry?.outline) {
      console.error(entry ? entry.problems.join('\n') : `no outline ${words[1]}`);
      process.exit(2);
    }
    let ok = 0;
    let n = 0;
    for (const ch of entry.outline.chapters)
      for (const sans of [...(ch.root ? [ch.sans] : []), ...ch.lines.map((l) => l.sans)]) {
        n++;
        if (await probe(sans, `${ch.name}: ${lineText(START_FEN, sans)}`)) ok++;
      }
    console.log(`\n${ok} of ${n} lines: every move in at least ${minGames} ${grounding}`);
  } else usage();
} finally {
  explorer.stop();
  db.close();
}
