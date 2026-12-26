// A video of a finished game (feature I21): the plan of it is core's (`videoShots`), here every frame
// is drawn on a canvas and encoded in the browser with Mediabunny (MPL-2.0). Nothing is sent anywhere.
// Loaded only when a video is made, so the page itself does not carry the encoder.

import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, WebMOutputFormat, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec } from 'mediabunny';
import { parsePosition, tune, videoCaption, videoLength, videoMusic, videoOutcome, videoShots, type Color, type MoveLabel, type Shot, type VideoGame, type VideoOptions } from '@chess-coach/core';
import { isKnightHop, knightArrowSvg } from './arrows.ts';
import { BETTER_COLOR } from './Board.tsx';
import { badgeSvg, labelColor, type LabelIcons } from './label-icons.ts';
import { boardLook, loadImage, pieceImages } from './picture.ts';

export type VideoSound = 'music' | 'moves' | 'off';
export type VideoLook = VideoOptions & { sound: VideoSound; orientation: Color; bar: boolean; coordinates: boolean; bentKnightArrows: boolean; labelIcons: LabelIcons; labelSquares: boolean };
export type VideoFile = { blob: Blob; extension: string; seconds: number; width: number; height: number; sound: boolean };

const FPS = 30;
const WIDTH = 1080;
const HEIGHT = 1350;
const SQUARE = 120;
const BOARD_Y = 96;
const FILES = 'abcdefgh';
const BITS = 2_500_000;

type Piece = { key: string; name: string };
type Slide = { name: string; from: string; to: string };

/** The pieces of a position: their squares and their names as the piece sets have them ("knight white"). */
function piecesOf(fen: string): Piece[] {
  const pos = parsePosition(fen);
  if (!pos) return [];
  return [...pos.board].map(([square, p]) => ({ key: `${FILES[square % 8]}${Math.floor(square / 8) + 1}`, name: `${p.role} ${p.color}` }));
}

/** What moves across the board for a move: the piece, and the rook with it when it castles. */
function slidesOf(fenBefore: string, from: string, to: string): Slide[] {
  const name = piecesOf(fenBefore).find((p) => p.key === from)?.name;
  if (!name) return [];
  const slides = [{ name, from, to }];
  if (name.startsWith('king') && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2) {
    const [a, b] = to[0] === 'g' ? ['h', 'f'] : ['a', 'd'];
    slides.push({ name: name.replace('king', 'rook'), from: `${a}${to[1]}`, to: `${b}${to[1]}` });
  }
  return slides;
}

/** Text that fits its place: smaller first, then cut off. */
function fitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, size: number, weight: number, family: string, least = 0.72) {
  let px = size;
  const font = () => (ctx.font = `${weight} ${px}px ${family}`);
  font();
  while (px > size * least && ctx.measureText(text).width > width) {
    px -= 1;
    font();
  }
  let shown = text;
  while (shown.length > 1 && ctx.measureText(shown).width > width) shown = `${shown.slice(0, -2).trimEnd()}…`;
  ctx.fillText(shown, x, y);
}

/** A text on at most two lines. */
function twoLines(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, size: number, family: string) {
  ctx.font = `400 ${size}px ${family}`;
  if (ctx.measureText(text).width <= width) return void ctx.fillText(text, x, y);
  const words = text.split(' ');
  let first = '';
  while (words.length && ctx.measureText(`${first} ${words[0]}`.trim()).width <= width) first = `${first} ${words.shift()}`.trim();
  ctx.fillText(first, x, y);
  fitText(ctx, words.join(' '), x, y + size * 1.3, width, size, 400, family, 0.8);
}

class Painter {
  readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly base = document.createElement('canvas');
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly game: VideoGame;
  private readonly o: VideoLook;
  private readonly boardX: number;
  private look!: ReturnType<typeof boardLook>;
  private pieces!: Map<string, HTMLImageElement>;
  private badges = new Map<MoveLabel, HTMLImageElement>();
  private arrows = new Map<number, HTMLImageElement>();
  private drawn = '';

  constructor(game: VideoGame, o: VideoLook) {
    this.game = game;
    this.o = o;
    for (const c of [this.canvas, this.base]) {
      c.width = WIDTH;
      c.height = HEIGHT;
    }
    const ctx = this.canvas.getContext('2d', { alpha: false });
    const baseCtx = this.base.getContext('2d', { alpha: false });
    if (!ctx || !baseCtx) throw new Error('this browser has no canvas');
    this.ctx = ctx;
    this.baseCtx = baseCtx;
    this.boardX = this.bar ? 88 : 60;
  }

  private get bar() {
    return this.o.bar && this.o.labels && this.game.moves.some((m) => m.win !== undefined);
  }

  /** Everything that has to be loaded first: the pieces, the labels' badges, the bent arrows, the typeface. */
  async prepare(shots: Shot[]) {
    this.look = boardLook();
    const names = new Set([this.game.startFen, ...this.game.moves.map((m) => m.fenAfter)].flatMap((fen) => piecesOf(fen).map((p) => p.name)));
    this.pieces = await pieceImages(names);
    if (!this.o.labels) return;
    const moves = shots.filter((s) => s.kind === 'move').map((s) => this.game.moves[s.ply - 1]!);
    for (const label of new Set(moves.map((m) => m.label).filter((l) => l !== undefined))) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * SQUARE}" height="${2 * SQUARE}" viewBox="0 -100 200 200">${badgeSvg(label, this.o.labelIcons)}</svg>`;
      this.badges.set(label, await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`));
    }
    for (const m of moves) {
      if (!m.best || !this.o.bentKnightArrows || !isKnightHop(m.best.from, m.best.to)) continue;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${5 * SQUARE}" height="${5 * SQUARE}" viewBox="-200 -200 500 500">${knightArrowSvg(m.best.from, m.best.to, this.o.orientation, { color: BETTER_COLOR, opacity: 0.85, lineWidth: 11 })}</svg>`;
      this.arrows.set(m.ply, await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`));
    }
  }

  private at(key: string): [number, number] {
    const file = FILES.indexOf(key[0]!);
    const rank = Number(key[1]) - 1;
    const white = this.o.orientation === 'white';
    return [this.boardX + (white ? file : 7 - file) * SQUARE, BOARD_Y + (white ? 7 - rank : rank) * SQUARE];
  }

  private middle(key: string): [number, number] {
    const [x, y] = this.at(key);
    return [x + SQUARE / 2, y + SQUARE / 2];
  }

  /** The part of a frame that does not change while the shot is in this phase. */
  private paintBase(shot: Shot, moving: boolean) {
    const key = `${shot.kind}${shot.ply}${shot.at}${moving}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const ctx = this.baseCtx;
    const { game, o, look } = this;
    ctx.fillStyle = look.bg;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const m = shot.ply >= 1 ? game.moves[shot.ply - 1] : undefined;

    // the players, each beside their own side of the board
    const top: Color = o.orientation === 'white' ? 'black' : 'white';
    const won = shot.kind === 'close' && shot.ply === game.moves.length ? (game.result === '1-0' ? 'white' : game.result === '0-1' ? 'black' : 'both') : null;
    for (const [side, y] of [[top, 52], [o.orientation, BOARD_Y + 8 * SQUARE + 46]] as const) {
      ctx.fillStyle = side === 'white' ? '#f5f5f7' : '#111113';
      ctx.strokeStyle = look.ink2;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.boardX + 15, y, 13, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = look.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const name = o.names ? (side === 'white' ? game.white : game.black) : side === 'white' ? 'White' : 'Black';
      fitText(ctx, name, this.boardX + 44, y, 700, 34, 600, look.family);
      if (won) {
        ctx.textAlign = 'right';
        fitText(ctx, won === 'both' ? '½' : won === side ? '1' : '0', this.boardX + 8 * SQUARE, y, 100, 38, 700, look.family);
      }
    }

    // the squares, the move that has just been made, a king in check
    for (let f = 0; f < 8; f++) {
      for (let r = 0; r < 8; r++) {
        ctx.fillStyle = (f + r) % 2 === 0 ? look.dark : look.light;
        ctx.fillRect(...this.at(`${FILES[f]}${r + 1}`), SQUARE, SQUARE);
      }
    }
    if (m && shot.kind !== 'open') {
      // in the colour of the move's label when the board does that too (D127)
      const tint = this.o.labels && this.o.labelSquares && m.label ? labelColor(m.label, this.o.labelIcons) : undefined;
      ctx.fillStyle = tint ?? look.lastMove;
      ctx.globalAlpha = tint ? 0.52 : 1;
      for (const k of [m.from, m.to]) ctx.fillRect(...this.at(k), SQUARE, SQUARE);
      ctx.globalAlpha = 1;
    }
    const fen = moving && m ? m.fenBefore : m ? m.fenAfter : game.startFen;
    if (!moving) {
      const pos = parsePosition(fen);
      const king = pos?.isCheck() ? pos.board.kingOf(pos.turn) : undefined;
      if (king !== undefined) {
        const [x, y] = this.at(`${FILES[king % 8]}${Math.floor(king / 8) + 1}`);
        const glow = ctx.createRadialGradient(x + SQUARE / 2, y + SQUARE / 2, 0, x + SQUARE / 2, y + SQUARE / 2, SQUARE * Math.SQRT1_2);
        glow.addColorStop(0, 'rgba(255, 0, 0, 1)');
        glow.addColorStop(0.25, 'rgba(231, 0, 0, 1)');
        glow.addColorStop(0.89, 'rgba(169, 0, 0, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(x, y, SQUARE, SQUARE);
      }
    }
    if (o.coordinates) {
      ctx.font = `700 ${SQUARE * 0.19}px ${look.family}`;
      const white = o.orientation === 'white';
      for (let i = 0; i < 8; i++) {
        const file = FILES[white ? i : 7 - i]!;
        const rank = white ? i + 1 : 8 - i;
        // in the corner of the square, in the other square's colour, like a printed diagram
        ctx.textAlign = 'right';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = i % 2 === 0 ? look.light : look.dark;
        ctx.fillText(file, this.boardX + (i + 1) * SQUARE - 6, BOARD_Y + 8 * SQUARE - 7);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(String(rank), this.boardX + 6, BOARD_Y + (7 - i) * SQUARE + 7);
      }
    }
    const sliding = new Set(moving && m ? slidesOf(m.fenBefore, m.from, m.to).map((s) => s.from) : []);
    for (const p of piecesOf(fen)) if (!sliding.has(p.key)) ctx.drawImage(this.pieces.get(p.name)!, ...this.at(p.key), SQUARE, SQUARE);

    // what the review says about it: the better move, and the label on the piece
    if (!moving && shot.kind === 'move' && m && o.labels) {
      if (m.best) this.arrow(ctx, m.ply, m.best.from, m.best.to);
      const badge = m.label && this.badges.get(m.label);
      if (badge) {
        const [x, y] = this.at(m.to);
        ctx.drawImage(badge, x, y - SQUARE, 2 * SQUARE, 2 * SQUARE);
      }
    }

    // the words
    const words = videoCaption(game, shot, o);
    const y = BOARD_Y + 8 * SQUARE + 130;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = words.label ? labelColor(words.label, this.o.labelIcons) : look.ink;
    fitText(ctx, words.title, this.boardX, y, 8 * SQUARE, 48, 700, look.family);
    ctx.fillStyle = look.ink2;
    if (words.text) twoLines(ctx, words.text, this.boardX, y + 58, 8 * SQUARE, 32, look.family);
  }

  private arrow(ctx: CanvasRenderingContext2D, ply: number, from: string, to: string) {
    const bent = this.arrows.get(ply);
    if (bent) {
      const [x, y] = this.at(from);
      return ctx.drawImage(bent, x - 2 * SQUARE, y - 2 * SQUARE, 5 * SQUARE, 5 * SQUARE);
    }
    const [x1, y1] = this.middle(from);
    const [x2, y2] = this.middle(to);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const w = (11 / 64) * SQUARE;
    const bx = x2 - Math.cos(angle) * 3 * w;
    const by = y2 - Math.sin(angle) * 3 * w;
    ctx.save();
    ctx.globalAlpha = 0.85;
    // one shape, so the shaft and the head do not show through each other
    ctx.beginPath();
    const side = (x: number, y: number, d: number): [number, number] => [x - Math.sin(angle) * d, y + Math.cos(angle) * d];
    ctx.moveTo(...side(x1, y1, w / 2));
    ctx.lineTo(...side(bx, by, w / 2));
    ctx.lineTo(...side(bx, by, 2 * w));
    ctx.lineTo(x2, y2);
    ctx.lineTo(...side(bx, by, -2 * w));
    ctx.lineTo(...side(bx, by, -w / 2));
    ctx.lineTo(...side(x1, y1, -w / 2));
    ctx.arc(x1, y1, w / 2, angle - Math.PI / 2, angle + Math.PI / 2, true);
    ctx.closePath();
    ctx.fillStyle = BETTER_COLOR;
    ctx.fill();
    ctx.restore();
  }

  /** White's winning chances in this frame: they go from one move's to the next while the piece moves. */
  private win(shot: Shot, part: number): number | undefined {
    const of = (ply: number) => (ply < 1 ? this.game.startWin : this.game.moves[ply - 1]!.win);
    const after = of(shot.ply);
    const before = shot.kind === 'move' ? of(shot.ply - 1) : after;
    if (after === undefined) return before;
    if (before === undefined) return after;
    return before + (after - before) * part;
  }

  /** One frame: `into` seconds into the shot. */
  frame(shot: Shot, into: number) {
    const moving = shot.kind === 'move' && into < shot.slide;
    this.paintBase(shot, moving);
    const ctx = this.ctx;
    ctx.drawImage(this.base, 0, 0);
    const m = this.game.moves[shot.ply - 1];
    const t = moving ? into / shot.slide : 1;
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    if (moving && m) {
      for (const s of slidesOf(m.fenBefore, m.from, m.to)) {
        const [x1, y1] = this.at(s.from);
        const [x2, y2] = this.at(s.to);
        ctx.drawImage(this.pieces.get(s.name)!, x1 + (x2 - x1) * ease, y1 + (y2 - y1) * ease, SQUARE, SQUARE);
      }
    }
    if (this.bar) {
      const white = Math.max(2, Math.min(98, this.win(shot, ease) ?? 50)) / 100;
      const height = 8 * SQUARE;
      const up = this.o.orientation === 'white';
      ctx.fillStyle = '#403d39';
      ctx.fillRect(40, BOARD_Y, 28, height);
      ctx.fillStyle = '#f0f0f0';
      ctx.fillRect(40, up ? BOARD_Y + height * (1 - white) : BOARD_Y, 28, height * white);
    }
  }
}

/** The sound of the whole video: the music, a click for each move, and how the game ended for the owner. */
async function soundtrack(game: VideoGame, shots: Shot[], o: VideoLook): Promise<AudioBuffer | null> {
  if (o.sound === 'off') return null;
  const seconds = videoLength(shots);
  const rate = 48_000;
  const ctx = new OfflineAudioContext(1, Math.ceil(seconds * rate), rate);
  const out = ctx.createDynamicsCompressor();
  out.connect(ctx.destination);
  const music = ctx.createGain();
  music.connect(out);
  // quieter at the end, under the last tune
  const end = shots.at(-1)!.at;
  music.gain.setValueAtTime(0.16, 0);
  music.gain.setValueAtTime(0.16, Math.max(0, end - 0.5));
  music.gain.linearRampToValueAtTime(0.0001, seconds);
  const note = (into: AudioNode, hz: number, at: number, length: number, level: number, type: OscillatorType) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0008, at + length);
    osc.connect(gain).connect(into);
    osc.start(at);
    osc.stop(at + length + 0.01);
  };
  if (o.sound === 'music') for (const n of videoMusic(seconds)) note(music, n.hz, n.at, n.length, n.level, 'triangle');
  for (const s of shots) {
    if (s.kind !== 'move') continue;
    const at = s.at + s.slide;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(240, at);
    osc.frequency.exponentialRampToValueAtTime(90, at + 0.07);
    gain.gain.setValueAtTime(0.3, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.09);
    osc.connect(gain).connect(out);
    osc.start(at);
    osc.stop(at + 0.1);
  }
  const outcome = videoOutcome(game);
  const last = shots.at(-1)!;
  if (outcome && last.kind === 'close' && last.ply === game.moves.length) for (const n of tune(outcome)) note(out, n.hz, last.at + 0.2 + n.at, n.length, 0.22, 'triangle');
  return ctx.startRendering();
}

/** Draws and encodes the whole video. `onProgress` gets 0 to 1; the signal stops it. */
export async function makeVideo(game: VideoGame, o: VideoLook, onProgress: (part: number) => void, signal: AbortSignal): Promise<VideoFile> {
  if (typeof VideoEncoder === 'undefined') throw new Error('this browser cannot make videos; use a recent Chrome or Edge');
  const shots = videoShots(game, o);
  const seconds = videoLength(shots);
  const size = { width: WIDTH, height: HEIGHT, bitrate: BITS };
  // MP4 with H.264 plays everywhere; a browser without that encoder makes a WebM file instead
  const avc = await getFirstEncodableVideoCodec(['avc'], size);
  const codec = avc ?? (await getFirstEncodableVideoCodec(['vp9', 'vp8'], size));
  if (!codec) throw new Error('this browser has no video encoder');
  const track = await soundtrack(game, shots, o);
  const audioCodec = track ? await getFirstEncodableAudioCodec(avc ? ['aac', 'opus'] : ['opus'], { numberOfChannels: 1, sampleRate: track.sampleRate, bitrate: 128_000 }) : null;
  if (signal.aborted) throw new DOMException('stopped', 'AbortError');

  const painter = new Painter(game, o);
  await painter.prepare(shots);
  const target = new BufferTarget();
  const output = new Output({ format: avc ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
  const video = new CanvasSource(painter.canvas, { codec, bitrate: BITS });
  output.addVideoTrack(video, { frameRate: FPS });
  const audio = track && audioCodec ? new AudioBufferSource({ codec: audioCodec, bitrate: 128_000 }) : null;
  if (audio) output.addAudioTrack(audio);
  await output.start();
  try {
    const sounds = audio ? audio.add(track!) : Promise.resolve();
    const frames = Math.round(seconds * FPS);
    let i = 0;
    for (let f = 0; f < frames; f++) {
      if (signal.aborted) throw new DOMException('stopped', 'AbortError');
      const t = f / FPS;
      while (i + 1 < shots.length && t >= shots[i + 1]!.at) i++;
      painter.frame(shots[i]!, t - shots[i]!.at);
      await video.add(t, 1 / FPS);
      if (f % 15 === 0) {
        onProgress(f / frames);
        // let the page breathe: the progress is shown and Stop can be pressed
        await new Promise((r) => setTimeout(r));
      }
    }
    await sounds;
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  onProgress(1);
  return { blob: new Blob([target.buffer!], { type: avc ? 'video/mp4' : 'video/webm' }), extension: avc ? 'mp4' : 'webm', seconds, width: WIDTH, height: HEIGHT, sound: !!audio };
}
