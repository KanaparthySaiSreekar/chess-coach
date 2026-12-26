// Lessons and model games (features F1, F5; CONTENT §8; PLAN WP 9.1, 9.4): the format, and the gates
// that need no engine. A lesson has Yusupov's chapter shape: a worked example that is shown, a
// matching problem the owner solves, a set on the one theme, then a mixed set with the theme hidden.
// An ending has its practice on the Endgames tab in place of the sets.
//
// The chess in a lesson is never the writer's word: each claim about a position is an assertion the
// rules (here) or the engine (on the server) must confirm, and each sentence goes through the
// validator like a live coach message.

import { anyToMove, describeMove, parsePosition, type Color, type Role } from './chess.ts';
import { materialOf } from './attacks.ts';
import { gateV1Puzzle, type GateResult, type Puzzle } from './content.ts';
import type { SkippedStep } from './facts.ts';

export const LESSON_BANDS = ['400–700', '700–1000'] as const;
export type LessonBand = (typeof LESSON_BANDS)[number];

/** What a machine must confirm about a worked example (gate V2). `at`: after that many moves of the line (the end when left out). */
export type LessonAssert = { at?: number } & (
  | { is: 'checkmate' | 'stalemate' | 'check' }
  /** no move of the line gives anything away (the engine judges every move of an example anyway) */
  | { is: 'sound' }
  /** over the whole line, the side that starts wins this piece and comes out ahead */
  | { is: 'wins'; piece: Role }
  /** the next move of the line is the only good one there (the engine) */
  | { is: 'only_move' }
  /** the result for the side that starts, with best play (the engine; the tablebases with five pieces or fewer) */
  | { is: 'winning' | 'draw' }
);

/** Where a set's puzzles come from: themes of the Lichess database within a range of ratings, or named puzzles of it. */
export type LessonSource = { themes: string[]; rating: [number, number]; count: number } | { ids: string[] };

/** A problem written for the lesson. `free`: several moves carry the idea; all that count are listed, and each must be sound. */
export type LessonProblem = { fen: string; solution: string[]; accepted?: string[]; free?: boolean; ask: string; explanation: string };

export type WorkedExample = { kind: 'worked_example'; fen: string; line: string[]; /** words[0] about the first position, words[n] after the n-th move; empty where there is nothing to say */ words: string[]; /** moves of the line (by index) that are shown as mistakes: the engine must call them so */ wrong?: number[]; assert: LessonAssert[] };
export type LessonSet = { kind: 'matching_problem' | 'theme_set' | 'mixed_set'; from?: LessonSource; problems?: LessonProblem[] };
export type LessonPractice = { kind: 'endgame'; topic: string; /** positions of the topic to reach the goal in */ solve: number };
export type LessonStep = WorkedExample | LessonSet | LessonPractice;

export type Lesson = {
  id: string;
  band: LessonBand;
  title: string;
  /** one line under the title: what the lesson is for, in plain words */
  about: string;
  /** lessons that come first */
  needs?: string[];
  /** the puzzle theme it teaches: how the profile knows the idea */
  motif?: string;
  /** the step of the thinking routine it trains: suggested first when that step is the one skipped most */
  habit?: SkippedStep;
  steps: LessonStep[];
};

/** A short game with a sentence for every move (F5). `guess`: moves (by index) the owner may be asked to find. */
export type ModelGame = { id: string; band: LessonBand; title: string; white: string; black: string; year: number; about: string; moves: string[]; words: string[]; guess: number[] };

export type LessonFile = { lessons: Lesson[] };
export type ModelGameFile = { games: ModelGame[] };

/** As stored (content items of type `lesson` and `model_game`). `fen` is the first position. */
export type LessonItem = Lesson & { order: number; fen: string };
export type ModelGameItem = ModelGame & { order: number; fen: string };

export const STEP_TITLE: Record<LessonStep['kind'], string> = { worked_example: 'Watch', matching_problem: 'Try it', theme_set: 'Practise it', mixed_set: 'Mixed: find the idea', endgame: 'Play it out' };

/** The positions of a line, the first one included; null at the first move that does not fit, with its index. */
export function positionsOf(fen: string, line: readonly string[]): { ok: true; fens: string[]; sans: string[]; squares: [string, string][] } | { ok: false; at: number } {
  const fens = [fen];
  const sans: string[] = [];
  const squares: [string, string][] = [];
  for (const [i, text] of line.entries()) {
    const pos = parsePosition(fens[i]!);
    const move = pos ? anyToMove(pos, text) : null;
    if (!pos || !move) return { ok: false, at: i };
    const info = describeMove(pos, move);
    fens.push(info.fenAfter);
    sans.push(info.san);
    squares.push([info.from, info.to]);
  }
  return { ok: true, fens, sans, squares };
}

/** The lesson's problem as a puzzle, so that the puzzle player and the puzzle gates take it as it is. */
export function problemPuzzle(p: LessonProblem, motif?: string): Puzzle {
  return { fen: p.fen, solution: p.solution, accepted: p.accepted?.length ? { 0: p.accepted } : undefined, themes: motif ? [motif] : [], kind: 'theme', explanation: p.explanation };
}

/** V1 for a lesson: every position is valid, every move is legal, every problem is a puzzle that holds together. */
export function gateV1Lesson(l: Lesson): GateResult {
  const fail = (detail: string): GateResult => ({ gate: 'V1', result: 'fail', detail });
  for (const [n, s] of l.steps.entries()) {
    const where = `step ${n + 1}`;
    if (s.kind === 'worked_example') {
      if (!parsePosition(s.fen)) return fail(`${where}: the position is not legal`);
      if (!s.line.length) return fail(`${where}: the example has no moves`);
      const r = positionsOf(s.fen, s.line);
      if (!r.ok) return fail(`${where}: move ${r.at + 1} (${s.line[r.at]}) is not legal`);
    } else if (s.kind !== 'endgame') {
      for (const [i, p] of (s.problems ?? []).entries()) {
        const v1 = gateV1Puzzle(problemPuzzle(p));
        if (v1.result !== 'pass') return fail(`${where}, problem ${i + 1}: ${v1.detail}`);
      }
    }
  }
  return { gate: 'V1', result: 'pass' };
}

/** V1 for a model game: every move is legal from the starting position, and the moves to guess are moves of one side. */
export function gateV1Game(g: ModelGame, startFen: string): GateResult {
  const r = positionsOf(startFen, g.moves);
  if (!r.ok) return { gate: 'V1', result: 'fail', detail: `move ${r.at + 1} (${g.moves[r.at]}) is not legal` };
  const bad = g.guess.find((i) => !Number.isInteger(i) || i < 0 || i >= g.moves.length);
  if (bad !== undefined) return { gate: 'V1', result: 'fail', detail: `there is no move ${bad + 1} to guess` };
  if (new Set(g.guess.map((i) => i % 2)).size > 1) return { gate: 'V1', result: 'fail', detail: 'the moves to guess are of both sides: the owner plays one' };
  return { gate: 'V1', result: 'pass' };
}

/** The assertions the rules can settle; null for one that needs the engine. */
export function checkAssert(s: WorkedExample, a: LessonAssert): { ok: boolean; detail?: string } | null {
  const r = positionsOf(s.fen, s.line);
  if (!r.ok) return { ok: false, detail: 'the line is not legal' };
  const at = a.at ?? s.line.length;
  const fen = r.fens[at];
  const pos = fen ? parsePosition(fen) : null;
  if (!pos) return { ok: false, detail: `there is no position after ${at} moves` };
  const where = at ? `after ${r.sans[at - 1]}` : 'in the first position';
  if (a.is === 'checkmate') return pos.isCheckmate() ? { ok: true } : { ok: false, detail: `${where} it is not checkmate` };
  if (a.is === 'stalemate') return pos.isStalemate() ? { ok: true } : { ok: false, detail: `${where} it is not stalemate` };
  if (a.is === 'check') return pos.isCheck() ? { ok: true } : { ok: false, detail: `${where} nobody is in check` };
  if (a.is === 'sound') return s.wrong?.length ? { ok: false, detail: 'it is called sound, but it shows a mistake' } : { ok: true };
  if (a.is === 'wins') {
    const start = parsePosition(s.fen)!;
    const me: Color = start.turn;
    const count = (p: typeof start) => p.board.pieces(me === 'white' ? 'black' : 'white', a.piece).size();
    const lead = (p: typeof start) => materialOf(p).diff * (me === 'white' ? 1 : -1);
    if (count(pos) >= count(start)) return { ok: false, detail: `the line does not win a ${a.piece}` };
    if (lead(pos) <= lead(start)) return { ok: false, detail: `the line takes a ${a.piece}, but the side that starts comes out no better` };
    return { ok: true };
  }
  return null;
}

const sentencesIn = (text: string) => text.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length;

/** V8 (teaching lint) for a lesson: its band, the worked example first and a matching problem after it, practice to finish, short words, known lessons before it. */
export function gateV8Lesson(l: Lesson, all: readonly Lesson[]): GateResult {
  const problems: string[] = [];
  if (!(LESSON_BANDS as readonly string[]).includes(l.band)) problems.push('the level band is not set');
  if (!l.title.trim() || !l.about.trim()) problems.push('the title or the line about it is missing');
  const kinds = l.steps.map((s) => s.kind);
  if (kinds[0] !== 'worked_example') problems.push('a new idea is shown first: the first step must be a worked example');
  if (!kinds.includes('matching_problem') || kinds.indexOf('matching_problem') < kinds.lastIndexOf('worked_example')) problems.push('a matching problem must follow the worked examples');
  if (!kinds.includes('endgame') && !(kinds.includes('theme_set') && kinds.at(-1) === 'mixed_set')) problems.push('it must go on to a set on the theme and end with a mixed set, or be played out on the Endgames tab');
  const at = all.findIndex((x) => x.id === l.id);
  for (const need of l.needs ?? []) {
    const i = all.findIndex((x) => x.id === need);
    if (i < 0) problems.push(`it needs "${need}", which is not a lesson`);
    else if (i >= at) problems.push(`it needs "${need}", which comes after it`);
  }
  for (const [n, s] of l.steps.entries()) {
    const where = `step ${n + 1}`;
    if (s.kind === 'worked_example') {
      if (s.words.length !== s.line.length + 1) problems.push(`${where}: ${s.words.length} texts for ${s.line.length} moves (one for the first position and one after each move)`);
      if (!s.words[0]?.trim() || !s.words.at(-1)?.trim()) problems.push(`${where}: the first and the last position need words`);
      if (!s.assert.length) problems.push(`${where}: nothing in it is asserted, so nothing could be checked`);
      for (const w of s.words) if (sentencesIn(w) > 3 || w.length > 300) problems.push(`${where}: "${w.slice(0, 40)}…" is too long (three sentences, 300 characters)`);
    } else if (s.kind === 'endgame') {
      if (!(s.solve >= 1)) problems.push(`${where}: how many positions to play out is not set`);
    } else {
      if (!s.from && !s.problems?.length) problems.push(`${where}: it has no problems`);
      if (s.from && 'themes' in s.from && (!s.from.themes.length || s.from.count < 1 || s.from.count > 10 || s.from.rating[0] >= s.from.rating[1])) problems.push(`${where}: the set needs themes, a range of ratings, and one to ten puzzles`);
      if (s.from && 'ids' in s.from && !s.from.ids.length) problems.push(`${where}: no puzzles are named`);
      if (s.kind === 'mixed_set' && s.from && 'themes' in s.from && s.from.themes.length < 2) problems.push(`${where}: a mixed set mixes at least two themes`);
      for (const p of s.problems ?? []) if (!p.ask.trim() || !p.explanation.trim()) problems.push(`${where}: a problem has no question or no explanation`);
    }
  }
  return problems.length ? { gate: 'V8', result: 'fail', detail: problems.join('; ') } : { gate: 'V8', result: 'pass' };
}

/** V8 for a model game: a band, short enough to sit through, one sentence for every move, something to guess. */
export function gateV8Game(g: ModelGame): GateResult {
  const problems: string[] = [];
  if (!(LESSON_BANDS as readonly string[]).includes(g.band)) problems.push('the level band is not set');
  if (g.moves.length > 50) problems.push('it is longer than 25 moves');
  if (g.words.length !== g.moves.length) problems.push(`${g.words.length} texts for ${g.moves.length} moves: every move gets one`);
  g.words.forEach((w, i) => {
    if (!w.trim()) problems.push(`move ${i + 1} (${g.moves[i]}) has no words`);
    else if (sentencesIn(w) > 2 || w.length > 240) problems.push(`the words for move ${i + 1} are too long`);
  });
  if (!g.guess.length) problems.push('there is no move to guess');
  return problems.length ? { gate: 'V8', result: 'fail', detail: problems.join('; ') } : { gate: 'V8', result: 'pass' };
}
