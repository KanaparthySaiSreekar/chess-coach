// Development aid: draw every move label's icon, in both sets (D127), at the sizes the page uses,
// on the dark and the light page, and save the sheet as a picture.
//   node tools/label-icons.ts [out.png]   (default data/shots/label-icons.png)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { LABEL_NAME, type MoveLabel } from '@chess-coach/core';
import { badgeSvg, discSvg, type LabelIcons } from '../packages/web/src/label-icons.ts';

const out = process.argv[2] ?? 'data/shots/label-icons.png';
mkdirSync(path.dirname(out), { recursive: true });
const LABELS: MoveLabel[] = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'miss', 'blunder', 'forced'];

const disc = (label: MoveLabel, icons: LabelIcons, size: number) => `<svg width="${size}" height="${size}" viewBox="0 0 100 100">${discSvg(label, icons)}</svg>`;
// the board badge on a light and a dark square, as chessground places it
const onSquare = (label: MoveLabel, icons: LabelIcons, light: boolean) =>
  `<svg width="84" height="84" viewBox="-20 -20 140 140"><rect width="100" height="100" fill="${light ? '#f0d9b5' : '#b58863'}"/>${badgeSvg(label, icons)}</svg>`;

const sheet = (icons: LabelIcons, theme: 'dark' | 'light') => `
  <section class="${theme}"><h2>${icons}, ${theme} page</h2><table>
    <tr><th></th>${LABELS.map((l) => `<th>${LABEL_NAME[l]}</th>`).join('')}</tr>
    <tr><td>move list (17 px)</td>${LABELS.map((l) => `<td>${disc(l, icons, 17)}</td>`).join('')}</tr>
    <tr><td>caption (24 px)</td>${LABELS.map((l) => `<td>${disc(l, icons, 24)}</td>`).join('')}</tr>
    <tr><td>large (64 px)</td>${LABELS.map((l) => `<td>${disc(l, icons, 64)}</td>`).join('')}</tr>
    <tr><td>on the board</td>${LABELS.map((l, i) => `<td>${onSquare(l, icons, i % 2 === 0)}</td>`).join('')}</tr>
  </table></section>`;

const html = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; font: 13px system-ui, sans-serif; }
  section { padding: 12px 16px; } .dark { background: #16171a; color: #ddd; } .light { background: #fbfaf7; color: #222; }
  h2 { margin: 0 0 8px; font-size: 14px; } td, th { padding: 4px 8px; text-align: center; font-weight: 500; } td:first-child { text-align: left; white-space: nowrap; }
</style>${sheet('raised', 'dark')}${sheet('raised', 'light')}${sheet('flat', 'dark')}`;

const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1320, height: 400 }, deviceScaleFactor: 1.5 });
await page.setContent(html);
await page.screenshot({ path: out, fullPage: true });
await browser.close();
console.log('saved', out);
