// A video of a finished game (feature I21): which positions it shows, for how long, and with which
// words. Everything comes from the game and what the stored review already says about it; no engine
// is asked. The page draws and encodes what is written here (web/src/video.ts).

import { describeMove, parsePosition, sanToMove, type Color } from './chess.ts';
import type { Outcome } from './games.ts';
import { BAD_LABELS, LABEL_NAME, type Judged, type MoveLabel } from './labels.ts';
import { pictureAllowed } from './picture.ts';
import type { AppMode, Mode } from './protocol.ts';
import { mainlineEnd, pathTo, type MoveTree } from './tree.ts';
import type { Note } from './tune.ts';

export type VideoMove = {
  /** 1 is the first move of the game */
  ply: number;
  /** "12." for White's twelfth move, "12..." for Black's */
  number: string;
  san: string;
  by: Color;
  from: string;
  to: string;
  fenBefore: string;
  fenAfter: string;
  check: boolean;
  label?: MoveLabel;
  why?: string;
  /** the move that should have been played, where the label is a slip */
  best?: { san: string; from: string; to: string };
  /** White's winning chances after the move, 0 to 100, where the engine has looked */
  win?: number;
};

export type VideoGame = {
  white: string;
  black: string;
  result: string;
  you?: Color;
  startFen: string;
  startWin?: number;
  moves: VideoMove[];
  /** the review's key moments, as half-move numbers */
  moments: number[];
};

export type VideoMoves = 'all' | 'highlights';
export type VideoPace = 'slow' | 'normal' | 'fast';
export type VideoOptions = { moves: VideoMoves; pace: VideoPace; /** the first and the last move shown */ from: number; to: number; /** labels, reasons and better moves */ labels: boolean; names: boolean };

/** One stretch of the video: a still position (`open`, `jump`, `close`), or a move being made and then looked at. `ply` is the move; 0 is the start. */
export type Shot = { kind: 'open' | 'move' | 'jump' | 'close'; ply: number; at: number; length: number; /** seconds the piece takes to get there */ slide: number };

const FINISHED = ['1-0', '0-1', '1/2-1/2'];

/**
 * Why this board cannot become a video, or null when it can. A finished game only (never one still
 * being played), never course material, and not while the owner is looking for a move it would show.
 */
export function videoProblem(o: { tab: AppMode; board: Mode; game?: { result: string }; moves: number; looking?: boolean }): string | null {
  if (!pictureAllowed(o.tab, o.board)) return 'Course material is never copied, so it cannot become a video.';
  if (o.tab !== 'analysis' || !o.game) return 'Open one of your finished games from My games first.';
  if (!FINISHED.includes(o.game.result)) return 'Only a finished game can become a video.';
  if (o.moves < 1) return 'This game has no moves.';
  if (o.looking) return 'First finish the moment you are looking at with the coach: the video would show its answer.';
  return null;
}

/** The game on the board as the video needs it: its main line, with what is already known about each move. */
export function videoGame(tree: MoveTree, info: { white: string; black: string; result: string; you?: Color; moments: number[] }): VideoGame {
  const line = pathTo(tree, mainlineEnd(tree));
  const moves = line.slice(1).map((node, i): VideoMove => {
    const before = line[i]!;
    const [, turn, , , , number] = before.fen.split(' ');
    const by: Color = turn === 'b' ? 'black' : 'white';
    const j: Judged | undefined = node.judged;
    return {
      ply: i + 1,
      number: `${number}${by === 'black' ? '...' : '.'}`,
      san: node.san!,
      by,
      from: node.from!,
      to: node.to!,
      fenBefore: before.fen,
      fenAfter: node.fen,
      check: !!node.check,
      ...(j ? { label: j.label, why: j.why, best: j.best && BAD_LABELS.has(j.label) ? squaresOf(before.fen, j.best) : undefined } : {}),
      win: node.gauge?.white,
    };
  });
  return { white: info.white, black: info.black, result: info.result, you: info.you, startFen: tree.rootFen, startWin: line[0]!.gauge?.white, moves, moments: info.moments };
}

function squaresOf(fen: string, san: string): VideoMove['best'] {
  const pos = parsePosition(fen);
  const move = pos && sanToMove(pos, san);
  if (!pos || !move) return undefined;
  const { from, to } = describeMove(pos, move);
  return { san, from, to };
}

/** The moves worth seeing when there is only time for the best of it: the key moments, the finest moves, the last one. */
export function highlights(game: VideoGame): number[] {
  const last = game.moves.length;
  const fine = game.moves.filter((m) => m.label === 'brilliant' || m.label === 'great').map((m) => m.ply);
  return [...new Set([...game.moments, ...fine, last])].filter((p) => p >= 1 && p <= last).sort((a, b) => a - b);
}

/** Is there anything to pick highlights from? Without a review there is only the last move. */
export const hasHighlights = (game: VideoGame) => highlights(game).length > 1;

const PACE: Record<VideoPace, { slide: number; hold: number; read: number; still: number }> = {
  slow: { slide: 0.35, hold: 1.7, read: 2.2, still: 2 },
  normal: { slide: 0.25, hold: 0.95, read: 1.6, still: 1.6 },
  fast: { slide: 0.16, hold: 0.45, read: 0.9, still: 1.1 },
};

/** The moves to show, in order: every one, or each highlight with the move before it and the answer to it. */
function shown(game: VideoGame, o: VideoOptions): number[] {
  const from = Math.max(1, Math.min(o.from, game.moves.length));
  const to = Math.max(from, Math.min(o.to, game.moves.length));
  const all = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (o.moves === 'all') return all;
  const around = new Set(highlights(game).flatMap((p) => [p - 1, p, p + 1]));
  const picked = all.filter((p) => around.has(p));
  return picked.length ? picked : all;
}

export function videoShots(game: VideoGame, o: VideoOptions): Shot[] {
  const pace = PACE[o.pace];
  const shots: Shot[] = [];
  let at = 0;
  const add = (kind: Shot['kind'], ply: number, length: number, slide = 0) => {
    shots.push({ kind, ply, at, length, slide });
    at += length;
  };
  let before: number | undefined;
  for (const ply of shown(game, o)) {
    if (before === undefined) add('open', ply - 1, pace.still);
    else if (ply !== before + 1) add('jump', ply - 1, pace.still * 0.75);
    const m = game.moves[ply - 1]!;
    // a move with a reason to read under it stays longer (the name of an opening is not one)
    const read = o.labels && m.label && m.label !== 'book' && (m.why || m.best) ? pace.read : 0;
    add('move', ply, pace.slide + pace.hold + read, pace.slide);
    before = ply;
  }
  if (before !== undefined) add('close', before, 3);
  return shots;
}

export const videoLength = (shots: Shot[]) => shots.reduce((n, s) => Math.max(n, s.at + s.length), 0);

/** "1:05" */
export function lengthText(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** How the game ended, from the owner's side when they played in it. */
export function videoOutcome(game: VideoGame): Outcome | undefined {
  if (!game.you) return undefined;
  return game.result === '1/2-1/2' ? 'draw' : (game.result === '1-0') === (game.you === 'white') ? 'win' : 'loss';
}

/** A long name is cut, so that it does not push the other one off the line. */
const short = (name: string) => (name.length > 22 ? `${name.slice(0, 21).trimEnd()}…` : name);

/** The words under the board: a heading, and a line below it. */
export function videoCaption(game: VideoGame, shot: Shot, o: VideoOptions): { title: string; text: string; label?: MoveLabel } {
  const m = game.moves[shot.ply - 1];
  if (shot.kind === 'move' && m) {
    const label = o.labels ? m.label : undefined;
    const why = label && m.why ? `${m.why.charAt(0).toUpperCase()}${m.why.slice(1)}.` : '';
    const best = label && m.best ? `${m.best.san} was best.` : '';
    return { title: `${m.number} ${m.san}${label ? `  ${LABEL_NAME[label]}` : ''}`, text: [why, best].filter(Boolean).join(' '), ...(label ? { label } : {}) };
  }
  if (shot.kind === 'close') {
    const whole = shot.ply === game.moves.length;
    const won = game.result === '1-0' ? 'White' : game.result === '0-1' ? 'Black' : null;
    const mate = game.moves.at(-1)?.san.endsWith('#');
    return { title: won ? `${won} won${mate && whole ? ' by checkmate' : ''}` : 'A draw', text: game.result.replace('1/2-1/2', '½–½').replace('-', '–') };
  }
  const next = game.moves[shot.ply];
  if (shot.kind === 'jump') return { title: 'Later in the game', text: next ? `Move ${next.number.replace(/\.+$/, '')}` : '' };
  const moves = Math.ceil(game.moves.length / 2);
  return { title: o.names ? `${short(game.white)} against ${short(game.black)}` : 'White against Black', text: `${moves} ${moves === 1 ? 'move' : 'moves'}` };
}

// ------------------------------------------------------------------ the music

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const BEAT = 60 / 92;
// four chords, round and round: C, A minor, F, G, as the notes of each
const CHORDS = [
  [48, 55, 60, 64, 67],
  [45, 52, 57, 60, 64],
  [41, 48, 53, 57, 60],
  [43, 50, 55, 59, 62],
];
// which note of the chord each half-beat plays, and a second figure so that it does not only repeat
const FIGURES = [
  [1, 2, 3, 4, 3, 2, 3, 2],
  [1, 3, 2, 4, 2, 3, 4, 3],
];

/** Quiet music for this many seconds, as notes: written by this program, so it is nobody else's. The same length always gives the same music. */
export function videoMusic(seconds: number): (Note & { level: number })[] {
  const notes: (Note & { level: number })[] = [];
  const bar = 4 * BEAT;
  for (let b = 0; b * bar < seconds; b++) {
    const chord = CHORDS[b % 4]!;
    const figure = FIGURES[Math.floor(b / 4) % 2]!;
    const push = (midi: number, at: number, length: number, level: number) => {
      if (at < seconds - 0.2) notes.push({ hz: hz(midi), at, length: Math.min(length, seconds - at), level });
    };
    push(chord[0]!, b * bar, bar * 0.95, 0.5);
    for (let i = 0; i < 8; i++) push(chord[figure[i]!]! + 12, b * bar + (i * BEAT) / 2, BEAT * 0.9, i % 4 === 0 ? 0.34 : 0.24);
  }
  return notes;
}
