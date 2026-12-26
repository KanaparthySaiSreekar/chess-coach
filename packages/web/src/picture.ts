// A picture of the board (feature I19): the board on the screen drawn again on a canvas, with its
// arrows, boxes and label, then saved as a file or copied. Nothing leaves this computer.

import type { Api } from '@lichess-org/chessground/api';
import { pictureName } from '@chess-coach/core';
import { toast } from './store.ts';

/** One square of the picture, in pixels: the board is 1,024 wide. */
const SQUARE = 128;
/** The edge around the squares, as a part of a square: room for the coordinates, or only for a label on the corner. */
const EDGE = { with: 54 / SQUARE, without: 18 / SQUARE };
// the board library draws its arrows on a layer that is itself 60% see-through
const ARROW_LAYER_OPACITY = 0.6;
const FILES = 'abcdefgh';
// the board library's own colour for the last move
const LAST_MOVE = 'rgba(155, 199, 0, 0.41)';

const boards = new Map<HTMLElement, Api>();

/** A board that is on the page; returns what takes it off the list again. */
export function offerPicture(el: HTMLElement, api: Api): () => void {
  boards.set(el, api);
  return () => void boards.delete(el);
}

/** The board the owner is looking at: the largest one on the screen. */
function boardOnScreen(): [HTMLElement, Api] | undefined {
  const width = (el: HTMLElement) => el.getBoundingClientRect().width;
  return [...boards].filter(([el]) => width(el) > 0).sort((a, b) => width(b[0]) - width(a[0]))[0];
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('a part of the picture did not load'));
    img.src = src;
  });
}

/** The colours and the typeface of the board on the screen: what a video of a game is drawn with too. */
export function boardLook() {
  const css = getComputedStyle(boardOnScreen()?.[0] ?? document.body);
  const colour = (name: string, otherwise: string) => css.getPropertyValue(name).trim() || otherwise;
  return { light: colour('--sq-light', '#f0d9b5'), dark: colour('--sq-dark', '#b58863'), lastMove: LAST_MOVE, bg: colour('--bg', '#161618'), ink: colour('--ink', '#f5f5f7'), ink2: colour('--ink-2', '#b0b0b4'), family: css.fontFamily };
}

/** The twelve pieces of the piece set in use, as its stylesheet has them. */
export async function pieceImages(wanted: Set<string>): Promise<Map<string, HTMLImageElement>> {
  const probe = document.createElement('span');
  probe.className = 'cg-wrap';
  probe.style.display = 'none';
  document.body.append(probe);
  try {
    const urls = [...wanted].map((name) => {
      const piece = document.createElement('piece');
      piece.className = name;
      probe.append(piece);
      // always url("…"), with a backslash before any quote inside; a picture written into the address itself can hold brackets
      const url = /^url\("(.*)"\)$/s.exec(getComputedStyle(piece).backgroundImage)?.[1]?.replace(/\\(.)/g, '$1');
      if (!url) throw new Error(`no picture of the ${name}`);
      return [name, url] as const;
    });
    return new Map(await Promise.all(urls.map(async ([name, url]) => [name, await loadImage(url)] as const)));
  } finally {
    probe.remove();
  }
}

/** One of the board library's drawing layers (arrows, boxes, the label) as an image as large as the picture, or nothing. */
async function layerImage(el: HTMLElement, cls: string, edge: number): Promise<HTMLImageElement | undefined> {
  const svg = el.querySelector<SVGSVGElement>(`svg.${cls}`);
  if (!svg?.querySelector('g')?.childElementCount) return undefined;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const { x, y, width, height } = svg.viewBox.baseVal;
  // wider by the edge, so a label on the corner square is not cut off
  copy.setAttribute('viewBox', `${x - edge} ${y - edge} ${width + 2 * edge} ${height + 2 * edge}`);
  const size = String((8 + 2 * edge) * SQUARE);
  copy.setAttribute('width', size);
  copy.setAttribute('height', size);
  for (const inner of copy.querySelectorAll('svg')) inner.setAttribute('overflow', 'visible');
  return loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`);
}

/** Draws the board as it is on the screen: its colours and pieces, the last move, a check, the drawings and the coordinates. */
async function paint(el: HTMLElement, api: Api): Promise<HTMLCanvasElement> {
  const { pieces, orientation, lastMove, check, coordinates } = api.state;
  const edge = coordinates ? EDGE.with : EDGE.without;
  const look = boardLook();
  const [images, below, boxes, arrows, marks] = await Promise.all([
    pieceImages(new Set([...pieces.values()].map((p) => `${p.role} ${p.color}`))),
    layerImage(el, 'cg-shapes-below', edge),
    layerImage(el, 'cg-custom-below', edge),
    layerImage(el, 'cg-shapes', edge),
    layerImage(el, 'cg-custom-svgs', edge),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.round((8 + 2 * edge) * SQUARE);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('this browser has no canvas');
  ctx.fillStyle = look.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const at = (key: string): [number, number] => {
    const file = FILES.indexOf(key[0]!);
    const rank = Number(key[1]) - 1;
    const col = orientation === 'white' ? file : 7 - file;
    const row = orientation === 'white' ? 7 - rank : rank;
    return [(edge + col) * SQUARE, (edge + row) * SQUARE];
  };
  const layer = (img: HTMLImageElement | undefined, opacity = 1) => {
    if (!img) return;
    ctx.globalAlpha = opacity;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;
  };

  for (let f = 0; f < 8; f++) {
    for (let r = 0; r < 8; r++) {
      ctx.fillStyle = (f + r) % 2 === 0 ? look.dark : look.light;
      ctx.fillRect(...at(`${FILES[f]}${r + 1}`), SQUARE, SQUARE);
    }
  }
  // the last move, and the board library's glow under a king in check
  ctx.fillStyle = look.lastMove;
  for (const key of lastMove ?? []) ctx.fillRect(...at(key), SQUARE, SQUARE);
  if (check) {
    const [x, y] = at(check);
    const glow = ctx.createRadialGradient(x + SQUARE / 2, y + SQUARE / 2, 0, x + SQUARE / 2, y + SQUARE / 2, SQUARE * Math.SQRT1_2);
    glow.addColorStop(0, 'rgba(255, 0, 0, 1)');
    glow.addColorStop(0.25, 'rgba(231, 0, 0, 1)');
    glow.addColorStop(0.89, 'rgba(169, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x, y, SQUARE, SQUARE);
  }
  layer(below);
  layer(boxes);
  for (const [key, p] of pieces) ctx.drawImage(images.get(`${p.role} ${p.color}`)!, ...at(key), SQUARE, SQUARE);
  layer(arrows, ARROW_LAYER_OPACITY);
  layer(marks);

  if (coordinates) {
    ctx.fillStyle = look.ink2;
    ctx.font = `600 ${SQUARE * 0.21}px ${look.family}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 8; i++) {
      ctx.fillText(FILES[i]!, at(`${FILES[i]}1`)[0] + SQUARE / 2, (8 + 1.5 * edge) * SQUARE);
      ctx.fillText(String(i + 1), (edge / 2) * SQUARE, at(`a${i + 1}`)[1] + SQUARE / 2);
    }
  }
  return canvas;
}

async function png(): Promise<Blob> {
  const board = boardOnScreen();
  if (!board) throw new Error('there is no board on this screen');
  const canvas = await paint(...board);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('it could not be drawn'))), 'image/png'));
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Save the board on the screen as a PNG file, in the browser's downloads folder. */
export async function savePicture(): Promise<void> {
  try {
    const url = URL.createObjectURL(await png());
    const a = document.createElement('a');
    a.href = url;
    a.download = pictureName(new Date());
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast('info', 'Picture saved in your downloads.');
  } catch (e) {
    toast('error', `Could not save the picture: ${why(e)}.`);
  }
}

/** Copy the board on the screen as a picture, ready to paste. */
export async function copyPicture(): Promise<void> {
  try {
    // the picture is handed over as a promise: the browser allows copying only straight after a click
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
    toast('info', 'Picture copied. Paste it anywhere.');
  } catch (e) {
    toast('error', `Could not copy the picture: ${why(e)}. Save it instead.`);
  }
}
