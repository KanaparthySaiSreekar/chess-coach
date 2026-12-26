// The move labels' icons (feature A17) as SVG text: the disc, its colour and its mark. Two sets, a
// setting (`display.labelIcons`, D127): "raised", the default, are discs with a darker rim and bold
// marks drawn as shapes, in the colours and symbols Chess.com uses for its labels (the owner asked
// for them, 2026-12-09); "flat" is the first design, a flat disc with the marks set in Arial. Both
// are drawn here: no picture is taken from Chess.com. Plain text, no React, so a tool can draw them.

import type { MoveLabel } from '@chess-coach/core';

export type LabelIcons = 'raised' | 'flat';

type Look = { color: string; glyph: (ink: string) => string };

// ---- the raised set: marks drawn in a 100 x 100 box, centred on (50, 47), the middle of the disc's face

/** a mark drawn around (0, 0), placed at x and scaled */
const at = (x: number, scale: number, body: string) => `<g transform="translate(${x} 47) scale(${scale})">${body}</g>`;
/** "!" */
const bar = (ink: string) => `<rect x="-6.5" y="-30" width="13" height="41" rx="6.5" fill="${ink}"/><circle cy="23" r="7" fill="${ink}"/>`;
/** "?" */
const hook = (ink: string) =>
  `<path d="M-13-11C-13-21-6-26 1-26C9-26 14-20 14-13C14-5 8-2 4 1C1 3 0 5 0 10" fill="none" stroke="${ink}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><circle cy="23" r="7" fill="${ink}"/>`;
const stroke = (ink: string, d: string, width = 12) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

const RAISED: Record<MoveLabel, Look> = {
  brilliant: { color: '#1baca6', glyph: (ink) => at(37, 0.95, bar(ink)) + at(63, 0.95, bar(ink)) },
  great: { color: '#5c8bb0', glyph: (ink) => at(50, 1.05, bar(ink)) },
  best: { color: '#81b64c', glyph: (ink) => `<path fill="${ink}" stroke="${ink}" stroke-width="4" stroke-linejoin="round" d="M50 15 59.4 35.6 81.9 38.1 65.2 53.4 69.8 75.6 50 64.4 30.2 75.6 34.8 53.4 18.1 38.1 40.6 35.6z"/>` },
  // a thumb up: the cuff, then the hand
  excellent: { color: '#96bc4b', glyph: (ink) => `<g fill="${ink}" transform="translate(0 -3)"><rect x="22" y="46" width="13" height="30" rx="3"/><path d="M40 47 50 28C52 23 60 24 59.5 30L57 42H71C76 42 79 46 78 50L74.5 70C74 74 71 76 67 76H40Z"/></g>` },
  good: { color: '#96af8b', glyph: (ink) => stroke(ink, 'M28 49 43 64 72 33', 13) },
  // an open book: two pages either side of the spine
  book: { color: '#a88865', glyph: (ink) => `<g fill="${ink}" transform="translate(0 -3)"><path d="M47 33C40 27 30 26 21 28V71C30 69 40 70 47 75Z"/><path d="M53 33C60 27 70 26 79 28V71C70 69 60 70 53 75Z"/></g>` },
  inaccuracy: { color: '#f7c045', glyph: (ink) => at(40, 0.85, hook(ink)) + at(69, 0.85, bar(ink)) },
  mistake: { color: '#e58f2a', glyph: (ink) => at(50, 1, hook(ink)) },
  miss: { color: '#ee6b55', glyph: (ink) => stroke(ink, 'M34 31 66 63M66 31 34 63', 13) },
  blunder: { color: '#ca3431', glyph: (ink) => at(33, 0.8, hook(ink)) + at(67, 0.8, hook(ink)) },
  forced: { color: '#8d97a3', glyph: (ink) => stroke(ink, 'M25 47H73M56 29 74 47 56 65', 11) },
};

// ---- the flat set (the first design): white marks on a disc of the label's colour

const text = (t: string, size = 62, dy = 0) => `<text x="50" y="${71 + dy}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${size}" fill="#fff">${t}</text>`;
const flat = (svg: string) => () => svg;
const FLAT: Record<MoveLabel, Look> = {
  brilliant: { color: '#1aa5a0', glyph: flat(text('!!', 60)) },
  great: { color: '#4a86c5', glyph: flat(text('!', 66)) },
  best: { color: '#6aa630', glyph: flat('<path fill="#fff" d="M50 17 59.6 38.8 83.3 41.2 65.5 57 70.6 80.3 50 68.4 29.4 80.3 34.5 57 16.7 41.2 40.4 38.8z"/>') },
  excellent: { color: '#6aa630', glyph: flat('<path fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" d="M17 53 31 67 57 37M45 62 50 67 83 33"/>') },
  good: { color: '#7d9f73', glyph: flat('<path fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" d="M27 52 43 68 73 34"/>') },
  book: { color: '#a5805a', glyph: flat('<path fill="none" stroke="#fff" stroke-width="7" stroke-linejoin="round" d="M50 31C42 25 31 24 21 27V71C31 68 42 69 50 75 58 69 69 68 79 71V27C69 24 58 25 50 31ZM50 31V75"/>') },
  inaccuracy: { color: '#e0a92b', glyph: flat(text('?!', 56)) },
  mistake: { color: '#e2852a', glyph: flat(text('?', 66)) },
  miss: { color: '#e06a4e', glyph: flat('<path fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" d="M32 32 68 68M68 32 32 68"/>') },
  blunder: { color: '#d33b34', glyph: flat(text('??', 60)) },
  forced: { color: '#7f8894', glyph: flat('<path fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" d="M24 50H74M56 31 76 50 56 69"/>') },
};

/** A label's colour in the chosen set. */
export const labelColor = (label: MoveLabel, icons: LabelIcons = 'raised') => (icons === 'flat' ? FLAT : RAISED)[label].color;

/** A colour darkened by a factor (0 to 1): the rim of a raised disc. */
function darker(hex: string, by: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const ch = (shift: number) =>
    Math.round(((n >> shift) & 255) * by)
      .toString(16)
      .padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

/** The disc and its mark in a 100 x 100 box; `shadow`: the soft shadow under it, for the board. */
export function discSvg(label: MoveLabel, icons: LabelIcons = 'raised', shadow = false): string {
  if (icons === 'flat') {
    const look = FLAT[label];
    return `<circle class="label-face" cx="50" cy="50" r="50" fill="${look.color}"${shadow ? ' stroke="rgba(0,0,0,0.35)" stroke-width="3"' : ''}/>${look.glyph('#fff')}`;
  }
  const look = RAISED[label];
  return (
    (shadow ? '<circle cx="50" cy="53" r="47" fill="rgba(0,0,0,0.32)"/>' : '') +
    `<circle cx="50" cy="50" r="47" fill="${darker(look.color, 0.7)}"/>` +
    `<circle class="label-face" cx="50" cy="47" r="44" fill="${look.color}"/>` +
    `<g transform="translate(0 2.5)">${look.glyph('rgba(0,0,0,0.2)')}</g>` +
    look.glyph('#fff')
  );
}

/** The badge for chessground: a disc on the top-right corner of the square the piece landed on. */
export function badgeSvg(label: MoveLabel, icons: LabelIcons = 'raised'): string {
  const place = icons === 'flat' ? 'translate(62 -8) scale(0.46)' : 'translate(60 -10) scale(0.5)';
  return `<g transform="${place}">${discSvg(label, icons, true)}</g>`;
}
