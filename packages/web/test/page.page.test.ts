// The page in a real browser (ARCHITECTURE §17: "Playwright, one happy path per phase").
// A real server is started here around an App with a scripted coach and a stand-in bot, on a free
// port and a throwaway data folder, and Chrome is driven against the built page.
//
//   npm run test:page        (builds the page first; needs Stockfish and Chrome; on AC power)

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gateV1Convert, gateV1Safety, gateV1Threat, legalMoves, mustPosition, playLine, problemPuzzle, START_FEN, speechChunks, spokenMessage, tune, type ConvertItem, type RepLine, type SafetyItem, type ServerMsg, type ThreatItem } from '@chess-coach/core';
import { App } from '../../server/src/app.ts';
import type { MoveSource } from '../../server/src/bots/service.ts';
import type { CoachTransport, TransportEvents } from '../../server/src/coach/transport.ts';
import { config } from '../../server/src/config.ts';
import { problemKey } from '../../server/src/lesson-pack.ts';
import { serve, type Served } from '../../server/src/http.ts';
import { SETTINGS } from '../../server/src/settings.ts';
import { wavBytes, type VoiceEngines } from '../../server/src/voice.ts';
import { fakeSites, ongoingCc } from '../../server/test/fake-sites.ts';
import { TEST_REPERTOIRE } from '../../core/test/fixtures/repertoire.ts';
import { labelColor } from '../src/label-icons.ts';

/** A white knight on a square, with the kings out of its way: the board field of a FEN. */
function knightAlone(square: string): string {
  const put = new Map([[square, 'N']]);
  // two far corners the knight neither stands on nor reaches
  const free = ['a1', 'h8', 'a8', 'h1'].filter((q) => q !== square && !(Math.abs(q.charCodeAt(0) - square.charCodeAt(0)) * Math.abs(Number(q[1]) - Number(square[1])) === 2));
  put.set(free[0]!, 'K').set(free[1]!, 'k');
  return [8, 7, 6, 5, 4, 3, 2, 1].map((r) => [...'abcdefgh'].map((f) => put.get(`${f}${r}`) ?? '1').join('')).join('/');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A coach process the test scripts: for each event it gets, it runs the next queued step.
type Step = (app: App, event: Record<string, any>) => Promise<void>;
class ScriptedCoach implements CoachTransport {
  running = false;
  steps: Step[] = [];
  app!: App;
  events: TransportEvents;
  constructor(events: TransportEvents) {
    this.events = events;
  }
  start() {
    this.running = true;
  }
  stop() {
    this.running = false;
  }
  send(text: string) {
    const event = JSON.parse(text);
    const step = this.steps.shift();
    void (async () => {
      await sleep(5);
      if (step) await step(this.app, event);
      this.events.result({ isError: false, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, apiMs: 1 });
    })();
  }
}

// stand-ins for the voice (A20, A21): a short silence for every sentence, and the owner always heard saying "Hint."
const voiceHeard: number[] = [];
const fakeVoice: VoiceEngines = {
  loadSpeaker: async () => ({ speak: async () => ({ samples: new Float32Array(2400), rate: 24000 }) }),
  loadListener: async () => ({
    listen: async (samples) => {
      voiceHeard.push(samples.length);
      return ' Hint. ';
    },
  }),
};

// a stand-in for Maia: the moves a test asks for, then always the first legal move; it can be made to wait
const botMoves: string[] = [];
let botWaits: Promise<void> | null = null;
const firstMoveBot: MoveSource = {
  state: 'ready',
  probabilities: async (req) => {
    if (botWaits) await botWaits;
    const r = playLine(req.startFen, req.moves);
    if (!r.ok) throw new Error('bad history');
    return [{ uci: botMoves.shift() ?? legalMoves(mustPosition(r.fens.at(-1)!))[0]!.uci, p: 1 }];
  },
  stop: () => {},
};

describe('the page in a browser', () => {
  let dir: string;
  let app: App;
  let coach: ScriptedCoach | undefined;
  let served: Served;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const quiet = { send: (_m: ServerMsg) => {} };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cc-page-'));
    // the fake microphone's recording: a second of quiet, a second of a voice-like tone, quiet again
    const mic = new Float32Array(48000 * 4.5);
    for (let i = 48000; i < 96000; i++) mic[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / 48000) * (0.6 + 0.4 * Math.sin((2 * Math.PI * 4 * i) / 48000));
    writeFileSync(path.join(dir, 'mic.wav'), wavBytes(mic, 48000));
    app = new App({
      repoRoot: config.repoRoot,
      dataDir: dir,
      stockfish: config.stockfish,
      syzygy: config.syzygy,
      claudePath: 'unused',
      openingsDir: config.openingsDir,
      mcpUrl: 'http://127.0.0.1:1/mcp',
      cloud: null,
      botSource: firstMoveBot,
      botNoDelay: true,
      sites: fakeSites().http,
      lichessToken: () => 'page-test-token',
      powerProbe: async () => true,
      voice: { dir: path.join(dir, 'voice'), engines: fakeVoice, checkFiles: false },
      makeTransport: (events) => {
        coach = new ScriptedCoach(events);
        coach.app = app;
        return coach;
      },
    });
    app.engine.signature = 'page-test';
    served = await serve(app, { host: '127.0.0.1', port: 0, webDist: path.join(config.repoRoot, 'packages', 'web', 'dist') });
    // a fake microphone that plays mic.wav, and sound allowed without a click (the voice, A20, A21)
    browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(dir, 'mic.wav')}%noloop`, '--autoplay-policy=no-user-gesture-required'] });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', permissions: ['microphone'] });
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(String(e)));
    // count the server's answers to a move (a board's state, a refusal), so that a drag can wait for its answer
    await page.addInitScript(() => {
      const Native = window.WebSocket;
      const kinds = new Set(['state', 'toast', 'game', 'puzzle', 'endgame', 'opening', 'safety', 'threat', 'convert', 'speed', 'lesson', 'today']);
      const w = window as unknown as { ccAnswers?: number };
      class Counted extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          this.addEventListener('message', (e) => {
            try {
              if (kinds.has((JSON.parse(String(e.data)) as { type: string }).type)) w.ccAnswers = (w.ccAnswers ?? 0) + 1;
            } catch {
              /* not JSON */
            }
          });
        }
      }
      window.WebSocket = Counted;
    });
    await page.goto(served.url);
    await page.waitForSelector('.board piece', { timeout: 20_000 });
  });

  afterAll(async () => {
    await browser?.close();
    await served?.close();
    await app?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  // every test starts from a clean analysis board, the coach off, no dialog open
  beforeEach(async () => {
    await page.keyboard.press('Escape');
    await app.onClientMessage(quiet, { type: 'coach', action: 'stop' });
    await app.onClientMessage(quiet, { type: 'mode', mode: 'analysis' });
    await app.onClientMessage(quiet, { type: 'new' });
    await app.onClientMessage(quiet, { type: 'clear_thread' });
    await app.onClientMessage(quiet, { type: 'preset', id: 'default' });
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 0);
  });

  /** Drag a piece from one square to another on the board that is showing (White at the bottom). */
  const drag = async (from: string, to: string, board = '.board') => {
    const box = (await page.locator(board).first().boundingBox())!;
    const sq = box.width / 8;
    const xy = (s: string): [number, number] => [box.x + (s.charCodeAt(0) - 97 + 0.5) * sq, box.y + (7 - (Number(s[1]) - 1) + 0.5) * sq];
    const [x1, y1] = xy(from);
    const [x2, y2] = xy(to);
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
    await page.mouse.move(x2, y2, { steps: 4 });
    const before = await answers();
    await page.mouse.up();
    // the next drag waits for the server's answer to this one: on a slow, hot laptop the page could otherwise still be showing
    // the turn before, and the next piece would not move (seen 2026-11-25). A drop that sends nothing waits out the timeout.
    await expect.poll(answers, { timeout: 1500, interval: 25 }).toBeGreaterThan(before).catch(() => {});
  };
  /** How many answers to a move (a board's state, a refusal) the page has had from the server. */
  const answers = () => page.evaluate(() => (window as unknown as { ccAnswers?: number }).ccAnswers ?? 0);
  /** Press one square of the board that is showing. */
  const press = async (square: string, board = '.board') => {
    const box = (await page.locator(board).first().boundingBox())!;
    const sq = box.width / 8;
    await page.mouse.click(box.x + (square.charCodeAt(0) - 97 + 0.5) * sq, box.y + (7 - (Number(square[1]) - 1) + 0.5) * sq);
  };
  const moves = async () => (await page.locator('.moves-scroll .san').allInnerTexts()).map((t) => t.replace(/\s+/g, ''));
  const focusFen = () => app.session.focusFen();
  const menu = async (name: string, item: string | RegExp) => {
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };

  /** What a picture of the board shows, read from its pixels: its size, the piece on every square ("w", "b" or nothing), and how much of a colour a square has. */
  const readPicture = (bytes: Buffer, o: { edge: number; flipped?: boolean; colour?: { square: string; rgb: [number, number, number] } }) =>
    page.evaluate(
      async ({ base64, o }) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const sq = img.width / (8 + 2 * o.edge);
        const corner = (square: string): [number, number] => {
          const f = square.charCodeAt(0) - 97;
          const r = Number(square[1]) - 1;
          return [(o.edge + (o.flipped ? 7 - f : f)) * sq, (o.edge + (o.flipped ? r : 7 - r)) * sq];
        };
        const near = (d: Uint8ClampedArray, i: number, rgb: ArrayLike<number>, by: number) => Math.abs(d[i]! - rgb[0]!) < by && Math.abs(d[i + 1]! - rgb[1]!) < by && Math.abs(d[i + 2]! - rgb[2]!) < by;
        const squares: Record<string, string> = {};
        const plain: Record<string, string> = {};
        for (const file of 'abcdefgh') {
          for (let rank = 1; rank <= 8; rank++) {
            const name = `${file}${rank}`;
            const [x, y] = corner(name);
            // the square's own colour, from its bottom left corner; then the middle of it (a white piece has much black outline)
            const own = ctx.getImageData(x + sq * 0.04, y + sq * 0.95, 1, 1).data;
            plain[name] = [own[0], own[1], own[2]].join(',');
            const d = ctx.getImageData(x + sq * 0.2, y + sq * 0.2, sq * 0.6, sq * 0.6).data;
            let other = 0;
            let white = 0;
            let black = 0;
            for (let i = 0; i < d.length; i += 4) {
              if (!near(d, i, own, 16)) other++;
              if (d[i]! > 225 && d[i + 1]! > 225 && d[i + 2]! > 225) white++;
              if (d[i]! < 60 && d[i + 1]! < 60 && d[i + 2]! < 60) black++;
            }
            if (other > (d.length / 4) * 0.12) squares[name] = white * 2 > black ? 'w' : black > 0 ? 'b' : '?';
          }
        }
        let coloured = 0;
        if (o.colour) {
          const [x, y] = corner(o.colour.square);
          const d = ctx.getImageData(x, y, sq, sq).data;
          for (let i = 0; i < d.length; i += 4) if (near(d, i, o.colour.rgb, 14)) coloured++;
        }
        return { width: img.width, height: img.height, squares, plain, coloured };
      },
      { base64: bytes.toString('base64'), o },
    );
  /** The pieces of a position, as readPicture gives them. */
  const onSquares = (fen: string) => {
    const out: Record<string, string> = {};
    fen.split(' ')[0]!.split('/').forEach((row, i) => {
      let f = 0;
      for (const c of row) {
        if (/\d/.test(c)) f += Number(c);
        else out[`${'abcdefgh'[f++]}${8 - i}`] = c === c.toUpperCase() ? 'w' : 'b';
      }
    });
    return out;
  };
  const savePicture = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), menu('Game', 'Save a picture of the board')]);
    expect(download.suggestedFilename()).toMatch(/^chess-board-\d{4}-\d\d-\d\d-\d{6}\.png$/);
    const bytes = readFileSync((await download.path())!);
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // a PNG file
    return bytes;
  };

  // ------------------------------------------------------------ Phase 3

  it('plays moves, steps back and branches into a side line (WP 3.7)', async () => {
    await drag('e2', 'e4');
    await drag('e7', 'e5');
    await drag('g1', 'f3');
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 3);
    expect(focusFen()).toContain('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b');
    // an illegal move is refused and the piece goes back
    await drag('a7', 'a4');
    await sleep(300);
    expect(await moves()).toHaveLength(3);
    // back one move, then a different move: a side line, the main line kept
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('.moves-scroll .san.current')?.textContent?.includes('e5'));
    await drag('f1', 'c4');
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 4);
    const tree = app.session.state.tree;
    const e5 = Object.values(tree.nodes).find((n) => n.san === 'e5')!;
    expect(e5.children.map((c) => tree.nodes[c]!.san)).toEqual(['Nf3', 'Bc4']);
    // Home and End walk the main line
    await page.keyboard.press('Home');
    await page.waitForFunction(() => !document.querySelector('.moves-scroll .san.current'));
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.querySelector('.moves-scroll .san.current')?.textContent?.includes('f3'));
  });

  it('pastes a PGN, steps through it, and switches the engine lines on and off (WP 3.8)', async () => {
    await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
    await page.locator('.modal textarea').fill('[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. Ng5) 4. c3 1-0');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 9);
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.querySelector('.moves-scroll .san.current')?.textContent?.includes('c3'));
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    expect(focusFen()).toContain('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b');
    // engine lines are hidden until switched on (Phase 3, done-when 3)
    expect(await page.locator('.pane-section.engine').count()).toBe(0);
    await page.getByRole('button', { name: 'View' }).click();
    await page.getByRole('switch', { name: 'Engine lines' }).click();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pane-section.engine', { timeout: 20_000 });
    await page.getByRole('button', { name: 'View' }).click();
    await page.getByRole('switch', { name: 'Engine lines' }).click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.pane-section.engine'));
    // a PGN that says the game is still being played is refused (fair play)
    await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
    await page.locator('.modal textarea').fill('[Result "*"]\n\n1. d4 d5 *');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await page.waitForSelector('.toast.error');
    expect(await page.locator('.toast.error').innerText()).toMatch(/still in progress/);
    expect(await moves()).toHaveLength(9);
  });

  it('sets up a position in the board editor and sends it to the analysis board (WP 3.8, I2)', async () => {
    await menu('Game', 'Set up a position…');
    await page.waitForSelector('.layout.editor');
    const state = page.locator('.setup-state');
    expect(await state.innerText()).toMatch(/A legal position, white to move/);
    // an empty board is not a position, and says why; the button is off
    await page.getByRole('button', { name: 'Clear the board' }).click();
    await expect.poll(() => state.innerText()).toMatch(/board is empty/);
    expect(await page.getByRole('button', { name: 'Analyse this position' }).isDisabled()).toBe(true);
    // place the two kings and a white rook by picking a piece and pressing squares
    await page.getByRole('button', { name: 'white king' }).click();
    await press('e1');
    await expect.poll(() => state.innerText()).toMatch(/exactly one king/);
    await page.getByRole('button', { name: 'black king' }).click();
    await press('e8');
    await page.getByRole('button', { name: 'white rook' }).click();
    await press('a1');
    await press('h1');
    await expect.poll(() => state.innerText()).toMatch(/A legal position, white to move/);
    expect(await page.locator('#ed-fen').inputValue()).toBe('4k3/8/8/8/8/8/8/R3K2R w - - 0 1');
    // castling is offered only where the king and that rook stand on their first squares
    expect(await page.getByRole('checkbox', { name: 'White, short (O-O)' }).isEnabled()).toBe(true);
    expect(await page.getByRole('checkbox', { name: 'Black, short (O-O)' }).isEnabled()).toBe(false);
    await page.getByRole('checkbox', { name: 'White, short (O-O)' }).check();
    expect(await page.locator('#ed-fen').inputValue()).toBe('4k3/8/8/8/8/8/8/R3K2R w K - 0 1');
    // pressing the same piece again takes it off; the eraser clears a square
    await press('h1');
    await expect.poll(() => page.locator('#ed-fen').inputValue()).toBe('4k3/8/8/8/8/8/8/R3K3 w - - 0 1');
    await page.getByRole('button', { name: 'Erase' }).click();
    await press('a1');
    await expect.poll(() => page.locator('#ed-fen').inputValue()).toBe('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    // a pasted FEN loads; the side that is not to move may not be in check
    await page.locator('#ed-fen').fill('4k3/8/8/8/8/8/8/4RK2 w - - 0 1');
    await expect.poll(() => state.innerText()).toMatch(/not to move is in check/);
    await page.getByRole('radio', { name: 'Black' }).click();
    await expect.poll(() => state.innerText()).toMatch(/A legal position, black to move/);
    await page.getByRole('button', { name: 'Analyse this position' }).click();
    await page.waitForFunction(() => !document.querySelector('.layout.editor'));
    expect(focusFen()).toBe('4k3/8/8/8/8/8/8/4RK2 b - - 0 1');
    expect(app.session.state.tree.rootFen).toBe('4k3/8/8/8/8/8/8/4RK2 b - - 0 1');
    // only a legal move can be played from it: the king must leave the e-file
    await drag('e8', 'e7');
    await sleep(300);
    expect(await moves()).toHaveLength(0);
    await drag('e8', 'd7');
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 1);
    // Escape leaves the editor without changing anything
    await menu('Game', 'Set up a position…');
    await page.waitForSelector('.layout.editor');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.layout.editor'));
    expect(await moves()).toHaveLength(1);
  });

  it('switches modes, resets the board and toggles from the View menu (WP 3.10)', async () => {
    await drag('e2', 'e4');
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 1);
    // the View menu's switches are the same settings as the settings window
    await page.getByRole('button', { name: 'View' }).click();
    const bar = page.getByRole('switch', { name: 'Eval bar' });
    expect(await bar.getAttribute('aria-checked')).toBe('true');
    await bar.click();
    await page.waitForFunction(() => !document.querySelector('.board-pair.with-bar'));
    await bar.click();
    await page.waitForSelector('.board-pair.with-bar');
    await page.keyboard.press('Escape');
    // to the bots and back: the analysis board is kept
    await page.getByRole('tab', { name: 'Play', exact: true }).click();
    await page.waitForSelector('.layout.play');
    await page.getByRole('tab', { name: 'Analysis board' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 1);
    // reset, from the dialog
    await page.getByRole('button', { name: 'Reset board' }).click();
    await page.getByRole('dialog', { name: 'Reset the board' }).getByRole('button', { name: 'Reset to the starting position' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 0);
  });

  it('the View menu scrolls to its last setting in a short window, every row at its full height', async () => {
    await page.setViewportSize({ width: 1280, height: 620 });
    try {
      await page.getByRole('button', { name: 'View' }).click();
      const menu = page.locator('.view-menu');
      await menu.waitFor();
      // the owner's report: the groups were squeezed to fit and clipped, so there was nothing to scroll
      const sizes = await menu.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, clipped: [...el.querySelectorAll('.group')].filter((g) => g.scrollHeight > g.clientHeight + 1).length, swatchesOut: [...el.querySelectorAll('.swatch')].filter((s) => s.getBoundingClientRect().right > el.getBoundingClientRect().right).length }));
      expect(sizes.clipped).toBe(0);
      expect(sizes.swatchesOut).toBe(0);
      expect(sizes.scroll).toBeGreaterThan(sizes.client);
      const box = (await menu.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 3000);
      await expect.poll(() => menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await expect.poll(() => page.getByRole('button', { name: 'All settings…' }).evaluate((b) => b.getBoundingClientRect().bottom <= b.closest('.view-menu')!.getBoundingClientRect().bottom + 1)).toBe(true);
      await page.keyboard.press('Escape');
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });

  it('keeps the keyboard inside a dialog and moves through a menu with the arrow keys (WP 3.11)', async () => {
    // the Game menu: Down moves through it, Escape closes it and gives the focus back
    await page.getByRole('button', { name: 'Game', exact: true }).click();
    const firstItem = await page.evaluate(() => document.activeElement?.textContent);
    expect(firstItem).toMatch(/Load a PGN or FEN/);
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/Set up a position/);
    await page.keyboard.press('End');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/Settings/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
    expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/Game/);
    // the settings window: Ctrl+comma opens it, Tab never leaves it, Escape closes it
    await page.keyboard.press('Control+,');
    await page.waitForSelector('.modal.settings');
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('.modal.settings'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.modal.settings'));
    // light and dark are both there (the Appearance setting)
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.appearance', value: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.appearance', value: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    // another piece set changes the pictures on the board (I9)
    const knight = () => page.evaluate(() => getComputedStyle(document.querySelector('.board piece.knight.white')!).backgroundImage);
    const classic = await knight();
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.pieceSet', value: 'merida' });
    await page.waitForFunction(() => document.documentElement.dataset.pieces === 'merida');
    const merida = await knight();
    expect(merida).toMatch(/^url\(/);
    expect(merida).not.toBe(classic);
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.pieceSet', value: 'cburnett' });
    await page.waitForFunction(() => !document.documentElement.dataset.pieces);
    expect(await knight()).toBe(classic);
  });

  it("keeps the owner's drawings with the position (WP 3.2)", async () => {
    await drag('e2', 'e4');
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 1);
    // a right-button drag draws an arrow
    const box = (await page.locator('.board').boundingBox())!;
    const sq = box.width / 8;
    const xy = (s: string): [number, number] => [box.x + (s.charCodeAt(0) - 97 + 0.5) * sq, box.y + (7 - (Number(s[1]) - 1) + 0.5) * sq];
    await page.mouse.move(...xy('d7'));
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(...xy('d5'), { steps: 5 });
    await page.mouse.up({ button: 'right' });
    await expect.poll(() => app.session.focusNode().drawings).toEqual([{ from: 'd7', to: 'd5', color: 'green' }]);
    // it is gone on another position and back on this one, and it is in the exported PGN
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => app.session.state.shapes.owner).toEqual([]);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => app.session.state.shapes.owner).toHaveLength(1);
    await page.waitForFunction(() => document.querySelectorAll('.cg-shapes g line').length >= 1);
    expect(app.session.pgn()).toContain('[%cal Gd7d5]');
    // the page being brought up to date (an engine answer, a setting) leaves it on the board (seen 2026-12-03: it was wiped)
    app.session.touch();
    await page.waitForTimeout(400);
    expect(await page.locator('.cg-shapes g line[stroke="#15781B"]').count()).toBe(1);
    await menu('Game', 'Clear my drawings on this position');
    await expect.poll(() => app.session.focusNode().drawings).toBeUndefined();
  });

  it('a picture of the board: the saved file is an image with the position, its arrows and its label; copied too; never a course (I19, WP 3.13)', async () => {
    const set = (key: string, value: unknown) => app.onClientMessage(quiet, { type: 'setting', key, value } as never);
    await set('display.bestArrows', false);
    await set('display.moveLabels', false);
    await app.onClientMessage(quiet, { type: 'load', text: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6' });
    await app.onClientMessage(quiet, { type: 'nav', to: 'end' });
    await page.waitForFunction(() => document.querySelectorAll('.board cg-board piece').length === 32 && document.querySelectorAll('.board square.last-move').length === 2);
    const pieces = onSquares(focusFen());
    const edge = 54 / 128; // with coordinates
    const first = await readPicture(await savePicture(), { edge });
    expect([first.width, first.height]).toEqual([1132, 1132]);
    expect(first.squares).toEqual(pieces);
    // the squares of the last move are tinted, and the rest have the board's two colours
    expect(first.plain.a6).not.toBe(first.plain.g4);
    expect(new Set([first.plain.a3, first.plain.c3, first.plain.h4]).size).toBe(1);
    expect(first.plain.a3).not.toBe(first.plain.b3);
    await expect.poll(() => page.locator('.toast').innerText()).toMatch(/Picture saved/);

    // the board turned round, and another board
    await set('display.boardTheme', 'blue');
    await page.keyboard.press('f');
    await page.waitForSelector('.board.orientation-black');
    const turned = await readPicture(await savePicture(), { edge, flipped: true });
    expect(turned.squares).toEqual(pieces);
    expect(turned.plain.a3).toBe('140,162,173'); // the blue board's dark squares
    await set('display.boardTheme', 'brown');
    await page.keyboard.press('f');
    await page.waitForSelector('.board.orientation-white');
    // every piece set can be drawn
    const sets = SETTINGS.find((d) => d.key === 'display.pieceSet')!.options!;
    expect(sets.length).toBeGreaterThan(10);
    for (const name of [...sets.filter((v) => v !== 'cburnett'), 'cburnett']) {
      await set('display.pieceSet', name);
      await page.waitForFunction((v) => (document.documentElement.dataset.pieces ?? 'cburnett') === v, name);
      expect([name, Object.keys((await readPicture(await savePicture(), { edge })).squares).sort()]).toEqual([name, Object.keys(pieces).sort()]);
    }

    // an arrow of the owner's, across two empty squares
    await app.onClientMessage(quiet, { type: 'shapes', shapes: [{ from: 'g4', to: 'g5', style: 'owner', color: 'green' }] });
    await page.waitForFunction(() => document.querySelectorAll('.cg-shapes g line').length === 1);
    const drawn = await readPicture(await savePicture(), { edge });
    expect(Object.keys(drawn.squares).filter((k) => !pieces[k]).sort()).toEqual(['g4', 'g5']);
    await app.onClientMessage(quiet, { type: 'shapes', shapes: [] });

    // the move's label, in its own colour on the corner of its square
    await set('display.moveLabels', true);
    await page.waitForSelector('.verdict .badge', { timeout: 30_000 });
    await page.waitForFunction(() => document.querySelectorAll('.cg-custom-svgs circle.label-face').length === 1);
    const fill = (await page.locator('.cg-custom-svgs circle.label-face').getAttribute('fill'))!;
    const rgb = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16)) as [number, number, number];
    const labelled = await readPicture(await savePicture(), { edge, colour: { square: 'a6', rgb } });
    expect(labelled.coloured).toBeGreaterThan(500);
    expect((await readPicture(await savePicture(), { edge, colour: { square: 'h3', rgb } })).coloured).toBe(0);

    // without the coordinates there is only a thin edge, and the board is as large
    await set('display.coordinates', false);
    await page.waitForFunction(() => !document.querySelector('.board coords'));
    const bare = await readPicture(await savePicture(), { edge: 18 / 128 });
    expect([bare.width, bare.squares]).toEqual([1060, pieces]);
    await set('display.coordinates', true);

    // copied: the clipboard has the same picture
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await menu('Game', 'Copy a picture of the board');
    await expect.poll(() => page.locator('.toast').innerText()).toMatch(/Picture copied/);
    const copied = await page.evaluate(async () => {
      const item = (await navigator.clipboard.read())[0]!;
      const bytes = new Uint8Array(await (await item.getType('image/png')).arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    });
    expect((await readPicture(Buffer.from(copied, 'base64'), { edge })).squares).toEqual(pieces);

    // the board editor's own board
    await menu('Game', 'Set up a position…');
    await page.waitForSelector('.layout.editor .cg-wrap cg-board piece');
    await page.getByRole('button', { name: 'Clear the board' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.layout.editor cg-board piece').length === 0);
    expect((await readPicture(await savePicture(), { edge })).squares).toEqual({});
    await page.keyboard.press('Escape');

    // a course's board: the two commands are there and cannot be used
    app.session.state.mode = 'course';
    app.session.touch();
    await page.getByRole('button', { name: 'Game', exact: true }).click();
    await expect.poll(() => page.getByRole('menuitem', { name: 'Save a picture of the board' }).isDisabled()).toBe(true);
    expect(await page.getByRole('menuitem', { name: 'Copy a picture of the board' }).isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    app.session.state.mode = 'analysis';
    app.session.touch();

    // every other tab with a board has the commands too, and a tab without one does not
    for (const [mode, tab, there] of [['play', 'Play', 1], ['puzzles', 'Puzzles', 1], ['openings', 'Openings', 1], ['endgames', 'Endgames', 1], ['lessons', 'Lessons', 1], ['games', 'My games', 0], ['today', 'Today', 0]] as const) {
      await app.onClientMessage(quiet, { type: 'mode', mode });
      await expect.poll(() => page.locator('.mode.current').innerText()).toContain(tab);
      await page.getByRole('button', { name: 'Game', exact: true }).click();
      await page.waitForSelector('.menu[role="menu"]');
      expect([mode, await page.getByRole('menuitem', { name: 'Save a picture of the board' }).count()]).toEqual([mode, there]);
      await page.keyboard.press('Escape');
    }
  });

  // ------------------------------------------------------------ Phase 4

  it('labels a move, shows what it loses, and draws the better move in green (WP 4.11, 4.13)', async () => {
    await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
    await page.locator('.modal textarea').fill('[Result "1-0"]\n\n1.e4 e5 2.Nf3 Nc6 3.Bb5 Nf6 4.O-O Nxe4 5.Re1 Nd6 6.Bf1 f6 7.d4 Nc4 8.Bd3 d6 9.Bxc4 Qe7 10.a4 Qe6 1-0');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await page.keyboard.press('End');
    await page.waitForSelector('.verdict', { timeout: 30_000 });
    await expect.poll(() => page.locator('.verdict').innerText(), { timeout: 30_000 }).toMatch(/e6 is a (mistake|blunder): it loses a queen for a bishop\./);
    expect(await page.locator('.verdict .better-move').innerText()).toMatch(/\w/);
    // the better move is on the board as a green arrow, in its own brush
    await page.waitForFunction(() => !!document.querySelector('.cg-shapes g[cgHash*="better"], .cg-shapes line[stroke="#58a81c"], .cg-custom-svgs path[stroke="#58a81c"]'), undefined, { timeout: 30_000 });
    // switching the setting off takes the arrow away and leaves the sentence
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.betterMoveArrow', value: false });
    await page.waitForFunction(() => !document.querySelector('.cg-shapes line[stroke="#58a81c"], .cg-custom-svgs path[stroke="#58a81c"]'));
    expect(await page.locator('.verdict').innerText()).toMatch(/was best/);
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.betterMoveArrow', value: true });
    // a knight's best move is drawn bent like the move: a path with a corner, not a straight line
    await app.onClientMessage(quiet, { type: 'new' });
    await drag('e2', 'e4');
    await drag('e7', 'e5');
    await page.waitForFunction(() => !!document.querySelector('.cg-custom-svgs path[stroke="#6f4bd8"]'), undefined, { timeout: 30_000 });
    const d = await page.locator('.cg-custom-svgs path[stroke="#6f4bd8"]').first().getAttribute('d');
    expect(d).toMatch(/^M50 50L50 -150L/);
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.knightArrows', value: 'straight' });
    await page.waitForFunction(() => !document.querySelector('.cg-custom-svgs path[stroke="#6f4bd8"]'));
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.knightArrows', value: 'bent' });
  });

  it('starts the coach from the page, shows its checked message with a clickable move, and answers a chip with the coach off (WP 4.7, 4.8)', async () => {
    await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
    await page.locator('.modal textarea').fill('[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6 dxc6 5. Nxe5 Qd4 1-0');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await page.keyboard.press('End');
    await page.getByRole('button', { name: 'Start coach' }).click();
    await page.waitForSelector('.coach-state');
    // the scripted coach reads the facts and says one true thing, citing the fact
    const said: any = {};
    await expect.poll(() => !!coach).toBe(true);
    coach!.steps.push(async (a, ev) => {
      const hangs = ev.facts.facts.find((f: any) => f.type === 'hangs' && /knight/.test(f.text));
      said.fact = hangs;
      said.result = await a.tools.say({ seq: ev.seq, kind: 'explain', text: `Your knight {pc:Ne5} can be taken for free.`, claims: [hangs.id] });
    });
    await page.getByRole('textbox', { name: /Ask the coach/ }).fill('why is my knight in danger?');
    await page.keyboard.press('Enter');
    await expect.poll(() => said.result?.ok, { timeout: 40_000 }).toBe(true);
    await page.waitForSelector('.msg-coach');
    expect(await page.locator('.thread').innerText()).toMatch(/Your knight .* can be taken for free/);
    // an invented claim never reaches the page
    coach!.steps.push(async (a, ev) => {
      said.bad = await a.tools.say({ seq: ev.seq, kind: 'explain', text: 'Play {m:Qh5}: it wins a rook.', claims: [] });
    });
    await page.getByRole('textbox', { name: /Ask the coach/ }).fill('what should I do?');
    await page.keyboard.press('Enter');
    await expect.poll(() => said.bad?.ok, { timeout: 40_000 }).toBe(false);
    expect(await page.locator('.thread').innerText()).not.toMatch(/wins a rook/);
    // with the coach off, a chip is still answered from the same facts
    await page.getByRole('button', { name: 'Stop coach' }).click();
    await page.getByRole('button', { name: 'Start coach' }).waitFor();
    const before = await page.locator('.msg-coach').count();
    await page.getByRole('group', { name: 'Quick replies' }).getByRole('button').first().click();
    await expect.poll(() => page.locator('.msg-coach').count(), { timeout: 30_000 }).toBeGreaterThan(before);
  });

  it('the voice: text by default; switched on, a spoken "hint" is the Hint button and the reply is read out in words (A20, A21)', async () => {
    const spoken: string[] = [];
    const onRequest = (r: { url: () => string; postData: () => string | null }) => {
      if (r.url().endsWith('/api/voice/speak')) spoken.push((JSON.parse(r.postData() ?? '{}') as { text: string }).text);
    };
    page.on('request', onRequest);
    try {
      // text is the default: no microphone, the speaker off
      expect(await page.locator('.mic').count()).toBe(0);
      expect(await page.getByRole('switch', { name: 'The coach speaks aloud' }).first().getAttribute('aria-checked')).toBe('false');
      // both switched on from the View menu
      await page.getByRole('button', { name: /View/ }).click();
      await page.locator('.view-menu .quick-row', { hasText: 'The coach speaks aloud' }).getByRole('switch').click();
      await page.locator('.view-menu .quick-row', { hasText: 'Talk instead of typing' }).getByRole('switch').click();
      await page.keyboard.press('Escape');
      await page.waitForSelector('.mic');
      // a position with something to find
      await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
      await page.locator('.modal textarea').fill('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6 dxc6 5. Nxe5 Qd4');
      await page.getByRole('button', { name: 'Load', exact: true }).click();
      await page.keyboard.press('End');
      // the microphone: it opens, hears the recording, closes by itself at the pause, and the words are the Hint button
      const heardBefore = voiceHeard.length;
      await page.locator('.mic').click();
      await page.waitForSelector('.voice-caption');
      await expect.poll(() => voiceHeard.length, { timeout: 30_000 }).toBe(heardBefore + 1);
      // what was sent: the recording at 16 kHz, from about the first second to the pause after the tone
      expect(voiceHeard.at(-1)!).toBeGreaterThan(16000 * 2);
      await expect.poll(() => page.locator('.msg-owner').last().innerText(), { timeout: 30_000 }).toBe('Hint');
      await expect.poll(() => app.session.thread.filter((m) => m.from === 'coach').length, { timeout: 30_000 }).toBeGreaterThan(0);
      // the reply (from the facts, the coach is off) is read out: its first sentence, moves in words
      const reply = app.session.thread.filter((m) => m.from === 'coach').at(-1)!;
      await expect.poll(() => spoken.length, { timeout: 30_000 }).toBeGreaterThan(0);
      expect(spoken[0]).toBe(speechChunks(spokenMessage(reply))[0]);
      expect(await page.locator('.mic').count()).toBe(1);
      expect(await page.locator('.voice-caption').count()).toBe(0);
      // the speaker in the coach's head switches the voice off again
      await page.getByRole('switch', { name: 'The coach speaks aloud' }).first().click();
      await expect.poll(() => app.settings.get('voice.speak')).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      page.off('request', onRequest);
      await app.onClientMessage(quiet, { type: 'setting', key: 'voice.speak', value: false });
      await app.onClientMessage(quiet, { type: 'setting', key: 'voice.listen', value: false });
    }
  });

  // ------------------------------------------------------------ Phase 7

  it('plays a game against a bot with a clock, and the finished game goes to the library and the analysis board (WP 7.3)', async () => {
    await page.getByRole('tab', { name: 'Play', exact: true }).click();
    await page.waitForSelector('.layout.play');
    await page.locator('.bot').first().click();
    // no clock by default; a rapid one when asked
    await expect.poll(() => page.locator('.time-controls .chip.on').innerText()).toBe('No clock');
    await page.locator('.time-controls .chip', { hasText: '10 + 5' }).click();
    await expect.poll(() => page.locator('.time-controls .chip.on').innerText()).toBe('10 + 5');
    await page.getByRole('button', { name: /^Play / }).click();
    await expect.poll(() => app.play.game.status).toBe('playing');
    expect(app.play.game.time).toEqual({ base: 600, inc: 5 });
    await expect.poll(() => page.locator('.play-side .clock').count()).toBe(2);
    expect(await page.locator('.your-clock .clock').innerText()).toMatch(/^(10:00|9:5\d)$/);
    const you = app.play.game.you;
    if (you === 'black') await expect.poll(() => Object.keys(app.play.game.tree.nodes).length).toBeGreaterThan(1);
    // one move each: the bot answers
    const n = Object.keys(app.play.game.tree.nodes).length;
    await drag(you === 'white' ? 'e2' : 'e7', you === 'white' ? 'e4' : 'e5');
    await expect.poll(() => Object.keys(app.play.game.tree.nodes).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(n + 1);
    // nothing from the engine is shown during a game
    expect(await page.locator('.evalbar, .verdict').count()).toBe(0);
    await page.getByRole('button', { name: 'Resign' }).click();
    await page.getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => app.play.game.status).toBe('over');
    // the finished game is in the library, with the owner's side and its clock
    const saved = app.db.getGame(app.play.game.libraryId!)!;
    expect(saved).toMatchObject({ you, outcome: 'loss', timeControl: '10+5' });
    await page.getByRole('button', { name: /Review/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length >= 1);
    expect(app.mode).toBe('analysis');
    expect(app.session.state.game?.id).toBe(saved.id);
    await app.onClientMessage(quiet, { type: 'setting', key: 'play.timeControl', value: 'untimed' });
    await app.onClientMessage(quiet, { type: 'library', action: 'remove', id: saved.id });
  });

  it('a game against the coach: asked for in the analysis chat, played on the Play tab, with the chat and the hints beside it (F10, WP 7.9)', async () => {
    if (app.play.game.status !== 'idle') await app.onClientMessage(quiet, { type: 'game', action: 'new' });
    // it speaks when asked, so that each scripted step below answers the question it is there for
    await app.onClientMessage(quiet, { type: 'setting', key: 'play.coachTalks', value: 'silent' });
    // the analysis board's coach plays no moves itself: it offers the game
    await page.getByRole('textbox', { name: /Ask the coach/ }).fill('Play me');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'I play White', exact: true }).click();
    await expect.poll(() => app.play.game.status).toBe('playing');
    await page.waitForSelector('.play-side.coached');
    expect(app.play.game).toMatchObject({ coached: true, you: 'white' });
    expect(await page.locator('.play-side .bot-card').innerText()).toMatch(/The coach[\s\S]*plays Black/);
    // a real match: the coach answers on the board
    await drag('e2', 'e4');
    await expect.poll(() => Object.keys(app.play.game.tree.nodes).length, { timeout: 15_000 }).toBe(3);
    await expect.poll(() => app.play.game.thinking).toBe(false);
    // the chat beside it
    const chat = page.locator('.play-side.coached');
    coach!.steps.push(async (a, ev) => {
      expect(ev).toMatchObject({ event: 'spar_ask', giveNow: 'explain', ownerSaid: 'what is a fork?' });
      await a.tools.say({ seq: ev.seq, kind: 'general', text: 'A fork is one move that attacks two things at once.' });
    });
    await chat.getByRole('textbox', { name: 'Ask the coach' }).fill('what is a fork?');
    await page.keyboard.press('Enter');
    await expect.poll(() => chat.innerText(), { timeout: 20_000 }).toMatch(/A fork is one move that attacks two things at once/);
    // the help: counted, and the move drawn on the board when it is asked for
    coach!.steps.push(async (a, ev) => {
      const best = ev.facts.facts.find((f: { type: string }) => f.type === 'best_move');
      await a.tools.say({ seq: ev.seq, kind: 'answer', text: `The move is {m:${ev.theMove}}.`, claims: [best.id] });
    });
    await chat.getByRole('button', { name: 'Just tell me' }).click();
    await expect.poll(() => app.play.game.help?.arrow?.length, { timeout: 20_000 }).toBe(2);
    await expect.poll(() => page.locator('.layout.play .board svg.cg-shapes line, .layout.play cg-container svg line').count()).toBeGreaterThan(0);
    await expect.poll(() => chat.innerText(), { timeout: 20_000 }).toMatch(/The move is/);
    // nothing else of the engine is shown, and none of it is in the analysis thread
    expect(await page.locator('.evalbar, .verdict').count()).toBe(0);
    await page.getByRole('button', { name: 'Resign' }).click();
    await page.getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => app.play.game.status).toBe('over');
    await page.getByRole('button', { name: 'Rematch (switch sides)' }).click();
    await expect.poll(() => app.play.game).toMatchObject({ status: 'playing', coached: true, you: 'black' });
    await app.onClientMessage(quiet, { type: 'game', action: 'resign' });
    await app.onClientMessage(quiet, { type: 'setting', key: 'play.coachTalks', value: 'every_move' });
    const saved = app.play.game.libraryId;
    await app.onClientMessage(quiet, { type: 'game', action: 'new' });
    // the coach is the first choice on the tab; the bots are still there
    expect(await page.locator('.coach-pick').getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('button', { name: 'Play the coach' }).waitFor();
    for (const g of app.library.view().games) if (g.id === saved || /The coach/.test(`${g.white} ${g.black}`)) await app.onClientMessage(quiet, { type: 'library', action: 'remove', id: g.id });
    await page.getByRole('tab', { name: 'Analysis board' }).click();
    await page.waitForSelector('.layout:not(.play) .board piece');
    expect(await page.locator('.thread').innerText()).not.toMatch(/A fork is one move/);
  });

  it('a move the review is not sure about has no label and says so; switched off, it gets one again (B11, WP 5.9)', async () => {
    await app.onClientMessage(quiet, { type: 'load', text: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. a4 d6' });
    await app.onClientMessage(quiet, { type: 'nav', to: 'end' });
    await page.waitForSelector('.layout:not(.play) .board piece');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => page.locator('.verdict .badge').count(), { timeout: 15_000 }).toBe(1);
    const node = app.session.focusNode();
    expect(node.san).toBe('a4');
    // as a review leaves it: looked at twice, two different answers
    await page.waitForTimeout(2500); // past the deeper look the board takes by itself
    app.facts.forgetLabel(app.session.state.tree.nodes[node.parent!]!.fen, 'a4');
    delete node.judged;
    node.unsure = true;
    app.session.touch();
    await expect.poll(() => page.locator('.verdict.unsure').innerText()).toMatch(/not sure about this move\. It looked twice and gave two different answers/);
    expect(await page.locator('.verdict .badge').count()).toBe(0);
    expect(await page.locator('.san.current').getAttribute('title')).toBe('The engine is not sure');
    // it stays so when the board is looked at again
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.locator('.verdict.unsure').count()).toBe(1);
    await app.onClientMessage(quiet, { type: 'setting', key: 'review.notSure', value: false });
    await expect.poll(() => page.locator('.verdict .badge').count(), { timeout: 15_000 }).toBe(1);
    expect(await page.locator('.verdict.unsure').count()).toBe(0);
    await app.onClientMessage(quiet, { type: 'setting', key: 'review.notSure', value: true });
  });

  it('play from here: a position on the analysis board played on against a bot, the moves before it kept, and tried again (F11, WP 7.10)', async () => {
    if (app.play.game.status !== 'idle') await app.onClientMessage(quiet, { type: 'game', action: 'new' });
    const games = app.library.view().games.length;
    await app.onClientMessage(quiet, { type: 'load', text: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 *' });
    // one step back from the end: Black to move after 3.Bc4
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => focusFen().split(' ')[1]).toBe('b');
    await page.getByRole('button', { name: 'Play from here', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Play from here' });
    await dialog.waitFor();
    expect(await dialog.innerText()).toMatch(/Black to move/);
    // the side whose turn it is, unless it is one of the owner's games; White here, so that the bot moves first
    expect(await dialog.getByRole('radio', { name: 'Black' }).getAttribute('aria-checked')).toBe('true');
    await dialog.getByRole('radio', { name: 'White' }).click();
    await dialog.getByRole('combobox').selectOption('maia-600');
    await dialog.getByRole('button', { name: 'Play', exact: true }).click();
    await page.waitForSelector('.layout.play .board piece');
    await expect.poll(() => app.play.game).toMatchObject({ status: 'playing', you: 'white', from: { ply: 5 }, bot: { id: 'maia-600' } });
    await expect.poll(() => Object.keys(app.play.game.tree.nodes).length, { timeout: 15_000 }).toBe(7);
    await expect.poll(() => page.locator('.layout.play .moves-scroll .san').count()).toBe(6);
    expect(await page.locator('.play-side').innerText()).toMatch(/Played on from 3\. Bc4/);
    // nothing of this game to take back yet but the bot's own move, and no clock
    expect(await page.locator('.play-side .clock').count()).toBe(0);
    await drag('d2', 'd3');
    await expect.poll(() => Object.keys(app.play.game.tree.nodes).length, { timeout: 15_000 }).toBe(9);
    expect(await page.locator('.evalbar, .verdict').count()).toBe(0);
    // while it is being played, another one is not started over it
    await page.getByRole('tab', { name: 'Analysis board' }).click();
    await page.getByRole('button', { name: 'Play from here', exact: true }).click();
    await page.getByRole('dialog', { name: 'Play from here' }).getByRole('button', { name: 'Open my game' }).click();
    await page.waitForSelector('.layout.play');
    await page.getByRole('button', { name: 'Resign' }).click();
    await page.getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => app.play.game.status).toBe('over');
    expect(app.library.view().games.length).toBe(games);
    await page.getByRole('button', { name: 'Try it again from there' }).click();
    await expect.poll(() => app.play.game).toMatchObject({ status: 'playing', you: 'white', from: { ply: 5 } });
    await expect.poll(() => Object.keys(app.play.game.tree.nodes).length, { timeout: 15_000 }).toBe(7);
    await app.onClientMessage(quiet, { type: 'game', action: 'resign' });
    // the analysis board was left as it was
    await page.getByRole('button', { name: 'Back to the analysis board' }).click();
    await page.waitForSelector('.layout:not(.play) .board piece');
    expect(await moves()).toHaveLength(6);
    await app.onClientMessage(quiet, { type: 'game', action: 'new' });
  });

  it('premoves: off at first; lined up while the bot thinks, played if still legal, dropped if not; and a tune for how the game ended (I20, I22, WP 7.11)', async () => {
    const set = (key: string, value: unknown) => app.onClientMessage(quiet, { type: 'setting', key, value } as never);
    // what the page plays: the pitches of every note
    await page.evaluate(() => {
      const w = window as unknown as { ccNotes: number[] };
      w.ccNotes = [];
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (when?: number) {
        w.ccNotes.push(Math.round(this.frequency.value));
        return start.call(this, when);
      };
    });
    const notes = async (want: 'win' | 'loss' | 'draw') => {
      const tuned = tune(want).map((n) => Math.round(n.hz));
      await expect.poll(() => page.evaluate(() => (window as unknown as { ccNotes: number[] }).ccNotes.join())).toContain(tuned.join());
    };
    const quietNow = () => page.evaluate(() => void ((window as unknown as { ccNotes: number[] }).ccNotes = []));
    // the bot waits before each move until the test lets it play one
    let letGo = () => {};
    const hold = () => {
      botWaits = new Promise((r) => (letGo = r));
    };
    const botPlays = (uci: string) => {
      botMoves.push(uci);
      const go = letGo;
      hold();
      go();
    };
    const made = () => app.play.pgn().replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    const lined = () => page.locator('.board square.current-premove:visible').count();
    const thinking = () => expect.poll(() => app.play.game.thinking).toBe(true);
    hold();
    try {
      if (app.play.game.status !== 'idle') await app.onClientMessage(quiet, { type: 'game', action: 'new' });
      expect(app.settings.get('play.premoves')).toBe(false);
      await app.onClientMessage(quiet, { type: 'mode', mode: 'play' });
      await page.waitForSelector('.layout.play');
      await app.onClientMessage(quiet, { type: 'game', action: 'start', bot: 'maia-600', color: 'white' });
      await page.waitForSelector('.play-side .game-status');
      // off: nothing can be lined up
      await drag('e2', 'e4');
      await thinking();
      await drag('d2', 'd4');
      await expect.poll(lined).toBe(0);
      botPlays('e7e5');
      await expect.poll(made).toMatch(/1\. e4 e5 \*/);
      await page.waitForTimeout(300);
      expect(made()).toMatch(/1\. e4 e5 \*/);

      // on: the bishop's move is lined up, and played as soon as the bot has moved
      await set('play.premoves', true);
      await drag('g1', 'f3');
      await thinking();
      await drag('f1', 'c4');
      expect(await lined()).toBe(2);
      expect(made()).toMatch(/2\. Nf3 \*/); // nothing is sent before its turn
      botPlays('b8c6');
      await expect.poll(made).toMatch(/2\. Nf3 Nc6 3\. Bc4 \*/);
      await expect.poll(lined).toBe(0);

      // no longer legal: dropped, and said so
      await drag('c4', 'f7');
      expect(await lined()).toBe(2);
      botPlays('d7d5');
      await expect.poll(() => page.locator('.toast').innerText()).toMatch(/no longer legal/);
      await expect.poll(lined).toBe(0);
      await page.waitForTimeout(300);
      expect(made()).toMatch(/3\. Bc4 d5 \*/);
      expect(app.play.game.thinking).toBe(false);

      // only one at a time, and a click on an empty square takes it off again
      await drag('e4', 'd5');
      await thinking();
      await drag('b1', 'c3');
      await drag('d2', 'd3');
      expect(await lined()).toBe(2);
      expect(await page.locator('.board square.current-premove:visible').evaluateAll((els) => els.map((e) => (e as unknown as { cgKey: string }).cgKey).sort())).toEqual(['d2', 'd3']);
      await press('h5');
      await expect.poll(lined).toBe(0);
      botPlays('d8d5');
      await expect.poll(made).toMatch(/4\. exd5 Qxd5 \*/);
      await page.waitForTimeout(300);
      expect(made()).toMatch(/4\. exd5 Qxd5 \*/);

      // the move before it taken back: it goes too
      await drag('c4', 'd5');
      await thinking();
      await drag('b1', 'c3');
      expect(await lined()).toBe(2);
      await page.getByRole('button', { name: /Take back/ }).click();
      await expect.poll(made).toMatch(/4\. exd5 Qxd5 \*/);
      await expect.poll(lined).toBe(0);
      await page.waitForTimeout(300);
      expect(made()).toMatch(/4\. exd5 Qxd5 \*/);

      botPlays('a7a6'); // the answer to the move taken back comes too late
      await page.waitForTimeout(200);
      expect(made()).toMatch(/4\. exd5 Qxd5 \*/);

      // a mistake is offered back first: the move lined up after it is dropped
      await drag('a2', 'a3');
      await thinking();
      await drag('b1', 'c3');
      expect(await lined()).toBe(2);
      app.play.game.offer = { ply: 9, what: 'lets their queen take your bishop', question: 'What did their queen attack?' };
      botPlays('d5c4');
      await expect.poll(() => page.locator('.toast').innerText()).toMatch(/first decide about your last move/);
      await page.waitForSelector('.undo-offer');
      await expect.poll(lined).toBe(0);
      expect(made()).toMatch(/5\. a3 Qxc4 \*/);

      // looking back at an earlier move: nothing can be lined up there, and what was is gone
      await drag('b1', 'c3');
      await thinking();
      await drag('d2', 'd3');
      expect(await lined()).toBe(2);
      await page.keyboard.press('ArrowLeft');
      await expect.poll(lined).toBe(0);
      await page.keyboard.press('ArrowRight');

      // resigned: the tune of a loss
      await quietNow();
      await page.getByRole('button', { name: 'Resign' }).click();
      await page.getByRole('button', { name: 'Yes' }).click();
      await page.waitForSelector('.game-result.lost');
      await notes('loss');

      // a premoved pawn becomes a queen without a question
      await app.onClientMessage(quiet, { type: 'game', action: 'new' });
      expect(app.play.start('maia-600', 'white', null, { from: { rootFen: '8/k7/7P/8/8/8/8/K7 w - - 0 1', moves: [] } })).toEqual({ ok: true });
      await page.waitForFunction(() => document.querySelectorAll('.board cg-board piece').length === 3);
      await drag('h6', 'h7');
      await thinking();
      await drag('h7', 'h8');
      expect(await lined()).toBe(2);
      botPlays('a7a6');
      await expect.poll(made).toMatch(/1\. h7 Ka6 2\. h8=Q \*/);
      expect(await page.locator('.promo').count()).toBe(0);

      // checkmate, and stalemate: the other two tunes
      for (const [square, shown, want] of [['c8', '.game-result.won', 'win'], ['c7', '.game-result.drew', 'draw']] as const) {
        await app.onClientMessage(quiet, { type: 'game', action: 'new' });
        app.play.start('maia-600', 'white', null, { from: { rootFen: 'k7/8/1K6/8/8/8/2Q5/8 w - - 0 1', moves: [] } });
        await page.waitForFunction(() => document.querySelectorAll('.board cg-board piece').length === 3);
        await page.waitForSelector('.play-side .game-status');
        await quietNow();
        await drag('c2', square);
        await page.waitForSelector(shown);
        await notes(want);
      }

      // sounds off: none; and a game that was already over says nothing when the page opens
      await set('display.sound', false);
      await app.onClientMessage(quiet, { type: 'game', action: 'new' });
      app.play.start('maia-600', 'white', null, { from: { rootFen: 'k7/8/1K6/8/8/8/2Q5/8 w - - 0 1', moves: [] } });
      await page.waitForSelector('.play-side .game-status');
      await quietNow();
      await drag('c2', 'c8');
      await page.waitForSelector('.game-result.won');
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => (window as unknown as { ccNotes: number[] }).ccNotes)).toEqual([]);
    } finally {
      botWaits = null;
      botMoves.length = 0;
      letGo();
      // the games finished here are not part of the owner's games in the tests that follow
      for (const g of app.library.view().games) await app.onClientMessage(quiet, { type: 'library', action: 'remove', id: g.id });
      await set('play.premoves', false);
      await set('display.sound', true);
      await app.onClientMessage(quiet, { type: 'game', action: 'new' });
    }
  });

  it('a mini-game: picked, its position and goal shown, played against a bot, and finished (WP 7.6)', async () => {
    await page.getByRole('tab', { name: 'Play', exact: true }).click();
    await page.waitForSelector('.layout.play');
    if (app.play.game.status !== 'idle') await app.onClientMessage(quiet, { type: 'game', action: 'new' });
    await page.locator('.mini', { hasText: 'Queen against pawns' }).click();
    await expect.poll(() => page.locator('.play-side').innerText()).toMatch(/Goal: Take every pawn before one becomes a queen\./);
    // the board shows the mini-game's position: eight black pawns, a white queen
    await expect.poll(() => page.locator('.layout.play .board piece.pawn.black').count()).toBe(8);
    expect(await page.locator('.layout.play .board piece.queen.white').count()).toBe(1);
    await page.getByRole('button', { name: /^Play it against / }).click();
    await expect.poll(() => app.play.game.mini?.id).toBe('queen-vs-pawns');
    await expect.poll(() => page.locator('.play-side').innerText()).toMatch(/Queen against pawns\. Take every pawn/);
    // a move: the queen takes a pawn; the bot answers
    await drag('d1', 'd7');
    await expect.poll(() => Object.keys(app.play.game.tree.nodes).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
    await page.getByRole('button', { name: 'Resign' }).click();
    await page.getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => app.play.game.status).toBe('over');
    // not one of the owner's games: it stays out of the library
    expect(app.play.game.libraryId).toBeUndefined();
    await expect.poll(() => page.getByRole('button', { name: 'Play it again' }).count()).toBe(1);
    await app.onClientMessage(quiet, { type: 'game', action: 'new' });
  });

  it('a promotion can be called off with Escape or a click beside it, and tried again; the question goes when the board moves on', async () => {
    const pieces = () => page.locator('.board cg-board piece');
    const promo = page.locator('.promo');
    await app.onClientMessage(quiet, { type: 'load', text: '8/P6k/8/8/8/8/8/K7 w - - 0 1' });
    await expect.poll(() => pieces().count()).toBe(3);
    const moves = () => Object.keys(app.session.state.tree.nodes).length - 1;
    await drag('a7', 'a8');
    await promo.waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => promo.count()).toBe(0);
    expect(moves()).toBe(0);
    await drag('a7', 'a8');
    await promo.waitFor();
    await page.locator('.promo-backdrop').click({ position: { x: 5, y: 300 } });
    await expect.poll(() => promo.count()).toBe(0);
    expect(moves()).toBe(0);
    // another move instead, and another position while the question is open
    await drag('a7', 'a8');
    await promo.waitFor();
    await app.onClientMessage(quiet, { type: 'load', text: '8/P6k/8/8/8/8/8/1K6 w - - 0 1' });
    await expect.poll(() => promo.count()).toBe(0);
    await drag('a7', 'a8');
    await promo.getByRole('button', { name: 'knight' }).click();
    await expect.poll(() => app.session.state.tree.nodes[app.session.state.focus]!.san).toBe('a8=N');
  });

  // ------------------------------------------------------------ Phase 5

  it("fetches the owner's games, lists them, opens one, and refuses a game in progress (WP 5.1, 5.2)", async () => {
    await app.onClientMessage(quiet, { type: 'setting', key: 'puzzles.fromGames', value: false });
    // no standing fair-play banner on the analysis board (the owner asked for its room back): the guard works without it
    expect(await page.locator('.layout:not(.games) .pane-left .notice').count()).toBe(0);
    await page.getByRole('tab', { name: 'My games' }).click();
    await page.waitForSelector('.layout.games');
    expect(await page.locator('.games-empty').count()).toBe(1);
    for (const [label, name] of [['Lichess', 'OwnerLichess'], ['Chess.com', 'OwnerChessCom']] as const) {
      const box = page.getByLabel(label, { exact: true });
      await box.fill(name);
      await box.press('Enter');
    }
    await page.getByRole('button', { name: 'Fetch new games' }).click();
    await expect.poll(() => page.locator('.game-row').count(), { timeout: 15_000 }).toBe(7);
    await expect.poll(() => page.locator('.games-head').innerText()).toMatch(/7 games · won 5, lost 1, drew 1/);
    await expect.poll(() => page.locator('.accounts').innerText()).toMatch(/2 games in progress/);
    await page.getByRole('radio', { name: 'Lost' }).click();
    await expect.poll(() => page.locator('.game-row').count()).toBe(1);
    // open it: the analysis board, the owner's side at the bottom, the game named above the moves
    await page.locator('.game-open').first().click();
    await page.waitForSelector('.board piece');
    await expect.poll(() => app.mode).toBe('analysis');
    expect(app.session.state.orientation).toBe('black');
    await expect.poll(() => page.locator('.opening').first().innerText()).toMatch(/1-0\s*rival_a – OwnerChessCom/);
    expect(await page.locator('.pane-left .notice').count()).toBe(0);
    // first the owner's own review (WP 5.5): nothing from the engine is on the page while it lasts
    await page.waitForSelector('.own-review');
    await page.keyboard.press('End');
    await expect.poll(() => page.locator('.own-review .btn').first().isEnabled()).toBe(true);
    await page.getByRole('button', { name: 'Mark this move as a turning point' }).click();
    await expect.poll(() => page.locator('.own-marks li').count()).toBe(1);
    expect(await page.locator('.moment, .verdict').count()).toBe(0);
    expect(await page.locator('.caption-held').innerText()).toMatch(/going through this game yourself first/);
    // the opening explorer keeps to the same gate (WP 8.2)
    await expect.poll(() => page.locator('.explorer').innerText()).toMatch(/going through this game yourself first/);
    expect(await page.locator('.explorer .ex-row').count()).toBe(0);
    await page.getByLabel('Your thoughts on the game').fill('I lost the thread in the middlegame.');
    await page.getByRole('button', { name: "Done: show the engine's view" }).click();
    // then the engine's view: its key moments appear under the moves, the first turning point marked (WP 5.3)
    await expect.poll(() => page.locator('.moment').count(), { timeout: 90_000 }).toBeGreaterThan(0);
    expect(await page.locator('.own-notes').innerText()).toMatch(/I lost the thread/);
    expect(await page.locator('.moment').count()).toBeLessThanOrEqual(3);
    expect(await page.locator('.moment-first').count()).toBe(1);
    expect(await page.locator('.moments-numbers').innerText()).toMatch(/^Your \d+ moves:/);
    await page.locator('.moment').first().click();
    await expect.poll(() => page.locator('.moment.current').count()).toBe(1);
    await expect.poll(() => page.locator('.verdict').innerText()).toMatch(/blunder|mistake|misses/i);
    // the written report (WP 5.7): takeaways from the game, the owner's own word for a tag, a note for next time
    await app.onClientMessage(quiet, { type: 'setting', key: 'review.chart', value: true });
    await page.locator('.report-open').click();
    await page.waitForSelector('.report');
    // the chart is an option; pointing at it reads out the move and how the game stood, in words
    await page.locator('.report-chart').scrollIntoViewIfNeeded();
    await page.locator('.report-chart').hover({ position: { x: 40, y: 40 } });
    await expect.poll(() => page.locator('.report-chart-tip').innerText()).toMatch(/(You are (winning|better|worse|losing)|About even)\s+\d+\.+ \S+/);
    expect(await page.locator('.report-chart-tip').innerText()).not.toMatch(/%/);
    expect(await page.locator('.report-takeaways li').count()).toBeGreaterThan(0);
    expect(await page.locator('.report-takeaways li').count()).toBeLessThanOrEqual(4);
    await page.locator('.report-moment select').first().selectOption('time');
    await expect.poll(() => app.review?.moments[0]?.stepBy).toBe('owner');
    await expect.poll(() => page.locator('.report-moment').first().innerText()).toMatch(/Your own word for it/);
    await page.getByLabel('A note for next time').fill('Check their last move first.');
    // Escape closes the report, like every other dialog (and the note is saved as the box loses the focus)
    await page.keyboard.press('Escape');
    await expect.poll(() => app.review?.ownerNote).toBe('Check their last move first.');
    expect(await page.locator('.report').count()).toBe(0);
    // going through them with the coach (WP 5.6): the position before the first mistake goes on the board, and
    // the coach asks about it or shows it (this coach says nothing, so the scripted one speaks)
    const focusBefore = app.session.state.focus;
    const said = await page.locator('.msg-coach').count();
    await page.getByRole('button', { name: /^Go through (it|them) with the coach$/ }).click();
    await page.waitForSelector('.replay-bar');
    await expect.poll(() => page.locator('.replay-bar').innerText()).toMatch(/Moment 1 of \d/);
    await expect.poll(() => page.locator('.msg-coach').count(), { timeout: 30_000 }).toBeGreaterThan(said);
    expect(app.session.state.focus).not.toBe(focusBefore);
    expect(app.review?.replay).toMatchObject({ index: 0 });
    // the moment in hand cannot be clicked through to its answer
    expect(await page.locator('.moment').first().isDisabled()).toBe(app.review!.replay!.phase === 'asking');
    await page.locator('.replay-bar').getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => page.locator('.replay-bar').count()).toBe(0);
    expect(app.review?.replay).toBeUndefined();
    // play from here (F11): the position before the first moment, the owner's side picked
    await page.locator('.moment-play').first().click();
    const fromHere = page.getByRole('dialog', { name: 'Play from here' });
    expect(await fromHere.getByRole('radio', { name: 'Black' }).getAttribute('aria-checked')).toBe('true');
    await fromHere.getByRole('button', { name: 'Cancel' }).click();
    // never from a game in progress, even one that got onto the board
    const shownGame = app.session.state.game!.id;
    expect(app.session.load(ongoingCc.games[1]!.fen).ok).toBe(true);
    const refused: string[] = [];
    const hears = { send: (m: ServerMsg) => void (m.type === 'toast' && refused.push(m.text)) };
    await app.onClientMessage(hears, { type: 'game', action: 'start', bot: 'maia-600', color: 'white', from: app.session.state.focus });
    await app.onClientMessage(hears, { type: 'game', action: 'coach', color: 'white', from: app.session.state.focus });
    expect(refused).toHaveLength(2);
    for (const r of refused) expect(r).toMatch(/game in progress on Chess\.com/);
    expect(app.play.game.status).not.toBe('playing');
    await app.onClientMessage(quiet, { type: 'library', action: 'open', id: shownGame });
    await expect.poll(() => page.locator('.moment').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    // the position of a Daily game in progress, pasted into the Load dialog: refused, and the board is left as it was
    const before = app.session.state.seq;
    await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
    await page.locator('.modal textarea').fill(ongoingCc.games[1]!.fen);
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await expect.poll(() => page.locator('.toast').innerText()).toMatch(/game in progress on Chess\.com/);
    expect(app.session.state.seq).toBe(before);
    // and the game itself, pasted on the Games screen
    await page.getByRole('tab', { name: 'My games' }).click();
    // the profile (WP 5.8): four figures from the games the engine has been through, and the journal beside them
    await expect.poll(() => page.locator('.profile-tile').count()).toBe(4);
    expect(await page.locator('.profile').innerText()).toMatch(/From 1 analysed game/);
    expect(await page.locator('.profile-value').first().innerText()).toMatch(/^\d/);
    expect(await page.locator('.journal li').count()).toBeGreaterThan(0);
    await page.getByLabel('A PGN, or a link to a game').fill(ongoingCc.games[1]!.pgn);
    await page.getByRole('button', { name: 'Add and open' }).click();
    await expect.poll(() => page.locator('.toast').innerText()).toMatch(/still in progress/);
    await page.getByRole('radio', { name: 'All' }).click();
    expect(await page.locator('.game-row').count()).toBe(7);
  });

  it('a video of a finished game: the saved file shows the moves, the label and the better move, with or without sound; nothing else can become one (I21, WP 12.4)', async () => {
    const set = (key: string, value: unknown) => app.onClientMessage(quiet, { type: 'setting', key, value } as never);
    const video = () => menu('Game', /Make a video of this game/);
    const said = (text: RegExp) => expect.poll(() => page.locator('.toast').innerText()).toMatch(text);
    const asked: string[] = [];
    const onRequest = (r: { url: () => string }) => void asked.push(r.url());
    try {
      if (app.session.state.orientation !== 'white') await app.onClientMessage(quiet, { type: 'flip' }); // an earlier test left Black at the bottom
      // a board that is not one of the owner's games
      await app.onClientMessage(quiet, { type: 'load', text: '1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0' });
      await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 7);
      await video();
      await said(/Open one of your finished games/);
      // one that has not ended
      const game = { id: 98765, white: 'OwnerName', black: 'rival_one', result: '*', you: 'white' as const };
      app.session.state.game = game;
      app.session.touch();
      await page.waitForTimeout(300);
      await video();
      await said(/Only a finished game/);
      expect(await page.locator('.video-sheet').count()).toBe(0);
      // a course's board
      app.session.state.game = { ...game, result: '1-0' };
      app.session.state.mode = 'course';
      app.session.touch();
      await page.waitForTimeout(300);
      await video();
      await said(/Course material is never copied/);
      app.session.state.mode = 'analysis';

      // a finished game, as a review leaves it: a blunder with its better move, and the key moment
      const tree = app.session.state.tree;
      const line = [tree.root];
      while (tree.nodes[line.at(-1)!]!.children[0]) line.push(tree.nodes[line.at(-1)!]!.children[0]!);
      tree.nodes[line[6]!]!.judged = { label: 'blunder', why: 'it allows checkmate in one', best: 'g6', sure: true } as never;
      line.forEach((id, i) => (tree.nodes[id]!.gauge = { white: i >= 6 ? 100 : 50 }));
      (app as unknown as { setReview: (v: unknown) => void }).setReview({ gameId: game.id, status: 'done', moments: [{ ply: 6, number: '3...', san: 'Nf6', by: 'black', fenBefore: tree.nodes[line[5]!]!.fen, label: 'blunder', why: 'it allows checkmate in one', best: 'g6', drop: 50, kind: 'mate', first: true }] });
      // while the coach is asking about a moment, its answer stays out of a video
      const review = app.review!;
      (app as unknown as { setReview: (v: unknown) => void }).setReview({ ...review, replay: { index: 0, total: 1, phase: 'asking', mode: 'ask' } });
      app.session.touch();
      await page.waitForTimeout(300);
      await video();
      await said(/First finish the moment/);
      (app as unknown as { setReview: (v: unknown) => void }).setReview(review);
      await page.waitForTimeout(300);

      await set('video.pace', 'fast');
      await video();
      const sheet = page.getByRole('dialog', { name: 'Make a video of this game' });
      await sheet.waitFor();
      const about = () => sheet.locator('.video-length').innerText();
      const whole = await about();
      // a part of the game is shorter; the end cannot come before the start
      await sheet.getByLabel('From').selectOption('5');
      expect(await about()).not.toBe(whole);
      await sheet.getByLabel('To').selectOption('2');
      expect(await sheet.getByLabel('From').inputValue()).toBe('2');
      await sheet.getByLabel('From').selectOption('1');
      await sheet.getByLabel('To').selectOption('7');
      expect(await about()).toBe(whole);

      /** Makes the video with the choices on the sheet, and saves it. */
      const make = async () => {
        await sheet.getByRole('button', { name: 'Make the video' }).click();
        await sheet.getByRole('link', { name: 'Save the video' }).waitFor({ timeout: 60_000 });
        const [download] = await Promise.all([page.waitForEvent('download'), sheet.getByRole('link', { name: 'Save the video' }).click()]);
        expect(download.suggestedFilename()).toMatch(/^chess-game-\d{4}-\d\d-\d\d-\d{6}\.(mp4|webm)$/);
        const bytes = readFileSync((await download.path())!);
        const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
        return { bytes, seconds: await input.computeDuration(), video: await input.getPrimaryVideoTrack(), audio: await input.getPrimaryAudioTrack() };
      };
      /** The board in the video at a moment, and the loudest the sound gets. */
      const frame = async (seconds: number, colour?: { square: string; rgb: [number, number, number] }) => {
        const png = await page.evaluate(async (t) => {
          const v = document.querySelector<HTMLVideoElement>('.video-result')!;
          if (v.readyState < 1) await new Promise((r) => (v.onloadedmetadata = r));
          v.currentTime = t;
          await new Promise((r) => (v.onseeked = r));
          await new Promise((r) => setTimeout(r, 120));
          const c = document.createElement('canvas');
          c.width = c.height = 960;
          c.getContext('2d')!.drawImage(v, 88, 96, 960, 960, 0, 0, 960, 960);
          return c.toDataURL('image/png').split(',')[1]!;
        }, seconds);
        return readPicture(Buffer.from(png, 'base64'), { edge: 0, colour });
      };
      const loudest = (bytes: Buffer) =>
        page.evaluate(async (b64) => {
          const data = await (await fetch(`data:application/octet-stream;base64,${b64}`)).arrayBuffer();
          const sound = await new AudioContext().decodeAudioData(data);
          return sound.getChannelData(0).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
        }, bytes.toString('base64'));

      page.on('request', onRequest);
      const first = await make();
      // what it is: the right size, as long as it said, with sound
      expect([first.video!.displayWidth, first.video!.displayHeight]).toEqual([1080, 1350]);
      expect(first.seconds).toBeGreaterThan(6);
      expect(Math.abs(first.seconds - Number(/(\d+):(\d+)/.exec(whole)![2]))).toBeLessThan(1);
      expect(first.audio).not.toBeNull();
      const peak = await loudest(first.bytes);
      expect(peak).toBeGreaterThan(0.05);
      expect(peak).toBeLessThanOrEqual(1);
      // what it shows: the start, the blunder with its mark and the green arrow to the better move, the end
      expect((await frame(0.2)).squares).toEqual(onSquares(tree.rootFen));
      const hex = labelColor('blunder');
      const blunder = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
      const atBlunder = first.seconds - 3 - 0.61 - 0.4; // just before the last move
      const slip = await frame(atBlunder, { square: 'f6', rgb: blunder });
      expect(slip.coloured).toBeGreaterThan(150);
      const green = await frame(atBlunder, { square: 'g6', rgb: [103, 168, 44] });
      expect(green.coloured).toBeGreaterThan(300);
      const last = await frame(first.seconds - 0.3);
      expect(last.squares).toEqual(onSquares(tree.nodes[line[7]!]!.fen));
      // nothing left this computer: every request went to the app's own server
      expect(asked.filter((u) => !u.startsWith(served.url) && !/^(blob|data):/.test(u))).toEqual([]);
      page.off('request', onRequest);

      // without sound, labels and the rest of the game
      await sheet.getByRole('button', { name: 'Change it' }).click();
      await sheet.getByRole('radio', { name: 'None' }).click();
      await sheet.getByLabel(/Move labels/).click();
      await sheet.getByLabel(/The players' names/).click();
      await sheet.getByLabel('To').selectOption('3');
      await expect.poll(() => app.settings.get('video.sound')).toBe('off');
      await expect.poll(() => app.settings.get('video.names')).toBe(false);
      const second = await make();
      expect(second.audio).toBeNull();
      expect(second.seconds).toBeLessThan(first.seconds - 2);
      // no labels, so no bar beside the board either: the board is in the middle
      const bare = await page.evaluate(async () => {
        const v = document.querySelector<HTMLVideoElement>('.video-result')!;
        if (v.readyState < 1) await new Promise((r) => (v.onloadedmetadata = r));
        v.currentTime = v.duration - 0.3;
        await new Promise((r) => (v.onseeked = r));
        await new Promise((r) => setTimeout(r, 120));
        const c = document.createElement('canvas');
        c.width = c.height = 960;
        c.getContext('2d')!.drawImage(v, 60, 96, 960, 960, 0, 0, 960, 960);
        return c.toDataURL('image/png').split(',')[1]!;
      });
      expect((await readPicture(Buffer.from(bare, 'base64'), { edge: 0 })).squares).toEqual(onSquares(tree.nodes[line[3]!]!.fen));

      // the highlights: fewer moves; stopped half way, nothing is made and the choices come back
      await sheet.getByRole('button', { name: 'Change it' }).click();
      await sheet.getByLabel('To').selectOption('7');
      const every = await about();
      await sheet.getByRole('radio', { name: 'The highlights' }).click();
      await expect.poll(about).not.toBe(every);
      await set('video.pace', 'slow');
      await sheet.getByRole('button', { name: 'Make the video' }).click();
      await sheet.getByRole('button', { name: 'Stop' }).click();
      await sheet.getByRole('button', { name: 'Make the video' }).waitFor();
      expect(await sheet.locator('.error').count()).toBe(0);
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('.video-sheet').count()).toBe(0);
      // Play tab: the board there is not offered for a video, only the analysis board's game is
      await app.onClientMessage(quiet, { type: 'mode', mode: 'play' });
      await page.waitForSelector('.layout.play');
      await page.getByRole('button', { name: 'Game', exact: true }).click();
      expect(await page.getByRole('menuitem', { name: /Make a video/ }).count()).toBe(0);
      await page.keyboard.press('Escape');
    } finally {
      page.off('request', onRequest);
      app.session.state.mode = 'analysis';
      for (const [k, v] of [['moves', 'all'], ['pace', 'normal'], ['sound', 'music'], ['labels', true], ['names', true]] as const) await set(`video.${k}`, v);
    }
  });

  // ------------------------------------------------------------ Phase 6

  it('solves a puzzle on its own board: a miss, a hint, the right moves, and the next one (WP 6.2)', async () => {
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 500_000 });
    const puzzle = (source: string, body: Record<string, unknown>) => app.content.submit({ type: 'puzzle_game', status: 'draft', source, licence: 'own', level: '400–700', gates: [], body: { themes: [], kind: 'mistake', ...body } as never });
    const first = await puzzle('game:900#11', { fen: '1r4k1/5ppp/8/8/8/8/3R1PPP/3R2K1 b - - 0 1', setup: 'Ra8', solution: ['Rd8+', 'Rxd8', 'Rxd8#'], themes: ['backRankMate'] });
    const second = await puzzle('game:900#21', { fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', solution: ['Rd8#'], themes: ['mateIn1'] });
    expect([first.status, second.status]).toEqual(['live', 'live']);
    await page.getByRole('tab', { name: /^Puzzles/ }).click();
    await page.waitForSelector('.layout.puzzles .board piece');
    // their set-up move is played in front of the owner, then it is the owner's move
    await expect.poll(() => page.locator('.layout.puzzles .turn').innerText(), { timeout: 10_000 }).toMatch(/Your move/);
    expect(await page.locator('.puzzle-task').innerText()).toMatch(/Find the better move/);
    expect(await page.locator('.puzzle-line').innerText()).toMatch(/a8/);
    // nothing from the engine is on the screen while the owner is looking
    expect(await page.locator('.evalbar, .verdict, .puzzle-themes').count()).toBe(0);
    // the idea is new to the owner (WP 6.9): it is named, and a worked example is offered before they try
    expect(await page.locator('.puzzle-guide p').innerText()).toBe('A new idea for you: Back-rank mate. Try it yourself, or watch how it works first.');
    expect(await page.getByRole('button', { name: 'Show me how it works' }).count()).toBe(1);
    // a miss: the piece goes back, and the app says what the move runs into
    await drag('h2', 'h3');
    await expect.poll(() => page.locator('.puzzle-says.wrong').innerText(), { timeout: 20_000 }).toMatch(/^Not that one\. h3/);
    expect(app.puzzles.view.moves).toHaveLength(1);
    // once tried, the example is no longer offered; the idea stays named
    expect(await page.locator('.puzzle-guide p').innerText()).toBe('Look for: Back-rank mate.');
    expect(await page.getByRole('button', { name: 'Show me how it works' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Hint', exact: true }).click();
    await expect.poll(() => page.locator('.puzzle-says.hint').innerText()).toMatch(/checks, your captures/);
    expect(await page.locator('.puzzle-tally').innerText()).toBe('1 hint · 1 miss');
    // the right move, their reply, and the mate
    await drag('d2', 'd8');
    await expect.poll(() => app.puzzles.view.moves.length, { timeout: 10_000 }).toBe(3);
    await expect.poll(() => page.locator('.layout.puzzles .turn').innerText()).toMatch(/Your move/);
    await drag('d1', 'd8');
    await expect.poll(() => page.locator('.puzzle-says.good').innerText(), { timeout: 20_000 }).toMatch(/^Solved\./);
    expect(await page.locator('.puzzle-themes').innerText()).toMatch(/Back-rank mate/);
    // on to the next one, and its answer on request
    await page.getByRole('button', { name: 'Next puzzle' }).click();
    await expect.poll(() => app.puzzles.view.id).toBe(second.id);
    await page.getByRole('button', { name: 'Show the answer' }).click();
    await expect.poll(() => page.locator('.puzzle-says.answer').innerText(), { timeout: 20_000 }).toMatch(/^The answer is on the board\./);
    expect(app.db.attemptsOf(first.id)).toMatchObject([{ result: 'solved', hints: 1, misses: 1 }]);
    expect(app.db.attemptsOf(second.id)).toMatchObject([{ result: 'shown' }]);
    await app.onClientMessage(quiet, { type: 'puzzle', action: 'close' });
  });

  it('asks whether a move is safe, says nothing until the owner answers, then gives each verdict (WP 6.6)', async () => {
    // the position before 3...Nf6 in the Scholar's Mate
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
    const nf6 = { san: 'Nf6', safe: false, why: 'Nf6 allows checkmate with Qxf7#.' };
    const g6 = { san: 'g6', safe: true, why: 'g6 blocks the queen.' };
    const save = (key: string, body: SafetyItem) => app.db.saveContent(key, { type: 'safety', status: 'live', source: 'game:901#6', licence: 'own', level: '400–700', gates: [gateV1Safety(body), { gate: 'V6', result: 'pass' }], body } as never);
    const first = save('game:901#6|safety|is_safe|Nf6', { fen, question: 'is_safe', candidates: [nf6], played: 'Nf6' });
    const second = save('game:901#6|safety|which_loses|Nf6,g6', { fen, question: 'which_loses', candidates: [nf6, g6], played: 'Nf6' });
    // checks and captures here; their threats are asked in an engine test of their own (D104)
    await app.onClientMessage(quiet, { type: 'setting', key: 'safety.listThreats', value: false });
    app.safety.refresh();
    await page.getByRole('tab', { name: /^Puzzles/ }).click();
    await page.locator('.puzzle-set', { hasText: 'Safety check' }).click();
    await expect.poll(() => page.locator('.puzzle-task').innerText(), { timeout: 10_000 }).toMatch(/You are thinking of\s*f6\. Before you decide: what can they do after it\?/);
    expect(app.safety.view.id).toBe(first);
    // nothing on the screen says which move is safe while the owner is deciding
    expect(await page.locator('.safety-verdict, .puzzle-says, .evalbar').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Not safe', exact: true }).count()).toBe(0);
    // the listing step: the board is the position after Nf6, drawn with Black (the owner) at the bottom,
    // and the owner makes White's checks and captures; every piece goes back
    const mirror = (sq: string) => String.fromCharCode(201 - sq.charCodeAt(0)) + String(9 - Number(sq[1]));
    await drag(mirror('c4'), mirror('f7'));
    await expect.poll(() => page.locator('.puzzle-says.good').innerText()).toMatch(/xf7\+ is a capture with check\.$/);
    await expect.poll(() => page.locator('.layout.puzzles .board piece:not(.ghost)').count()).toBe(32);
    await drag(mirror('h5'), mirror('h6'));
    await expect.poll(() => page.locator('.puzzle-says.wrong').innerText()).toMatch(/h6 is neither a check nor a capture\.$/);
    expect(await page.locator('.safety-found').innerText()).toMatch(/^Found:\s*\S*xf7\+$/);
    await page.getByRole('button', { name: "That's all" }).click();
    await expect.poll(() => page.locator('.safety-tally').innerText()).toMatch(/^You found 1 of 4\. Missed:/);
    await page.getByRole('button', { name: 'Not safe', exact: true }).click();
    await expect.poll(() => page.locator('.puzzle-says.good').innerText()).toBe('Right.');
    expect(await page.locator('.safety-verdict').allInnerTexts()).toEqual(['Not safe: Nf6 allows checkmate with Qxf7#.']);
    expect(await page.locator('.puzzle-tally').innerText()).toMatch(/In your game you played\s*f6\./);
    // the second: which of the two loses material? A wrong pick, and both verdicts
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => page.locator('.puzzle-task').innerText()).toMatch(/which one is not safe\?/);
    expect(app.safety.view.id).toBe(second);
    await page.locator('.play-actions .btn', { hasText: 'g6' }).click();
    await expect.poll(() => page.locator('.puzzle-says.wrong').innerText()).toBe('Not quite.');
    expect(await page.locator('.safety-verdict').allInnerTexts()).toEqual(['Not safe: Nf6 allows checkmate with Qxf7#.', 'Safe: g6 blocks the queen.']);
    expect(app.db.attemptsOf(first)).toMatchObject([{ result: 'solved', hints: 3 }]);
    expect(app.db.attemptsOf(second)).toMatchObject([{ result: 'shown', misses: 1 }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => page.locator('.layout.puzzles').innerText()).toMatch(/Nothing more to check today\./);
    await app.onClientMessage(quiet, { type: 'safety', action: 'close' });
    await app.onClientMessage(quiet, { type: 'puzzle', action: 'close' });
    await app.onClientMessage(quiet, { type: 'setting', key: 'safety.listThreats', value: true });
  });

  it("names their threat on a board with the turn passed, then finds a move that deals with it (WP 6.7)", async () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
    const body: ThreatItem = {
      fen,
      lastMove: { san: 'Bc4', from: 'f1', to: 'c4' },
      threat: { san: 'Qxf7#', from: 'h5', to: 'f7', mate: 1, delta: -1, what: 'it would be checkmate' },
      accepted: [],
      best: { san: 'g6', why: 'g6 blocks the queen.' },
      played: { san: 'Nf6', why: 'Nf6 allows checkmate with Qxf7#.' },
    };
    const id = app.db.saveContent('game:902#6|threat', { type: 'threat', status: 'live', source: 'game:902#6', licence: 'own', level: '400–700', gates: [gateV1Threat(body), { gate: 'V6', result: 'pass' }], body } as never);
    app.threat.refresh();
    await page.getByRole('tab', { name: /^Puzzles/ }).click();
    await page.locator('.puzzle-set', { hasText: "What's the threat?" }).click();
    await expect.poll(() => page.locator('.puzzle-task').innerText(), { timeout: 10_000 }).toBe('What is their threat? Make the move they would play if it were their turn.');
    expect(app.threat.view.id).toBe(id);
    expect(await page.locator('.layout.puzzles .turn').innerText()).toMatch(/If it were White's move: make their threat/);
    expect(await page.locator('.safety-verdict, .puzzle-says').count()).toBe(0);
    await page.getByRole('button', { name: 'Hint', exact: true }).click();
    await expect.poll(() => page.locator('.puzzle-says.hint').innerText()).toMatch(/^Look at their last move, Bc4\./);
    // the owner is Black, so the board is drawn with Black at the bottom; they make White's threat
    const mirror = (sq: string) => String.fromCharCode(201 - sq.charCodeAt(0)) + String(9 - Number(sq[1]));
    await drag(mirror('h5'), mirror('f7'));
    await expect.poll(() => page.locator('.puzzle-says.good').innerText(), { timeout: 20_000 }).toBe('Yes: that is their threat.');
    expect(await page.locator('.puzzle-task').innerText()).toBe('Now find a move that deals with it.');
    expect(await page.locator('.safety-verdict').innerText()).toMatch(/^Their threat:\s*\S*xf7#, it would be checkmate\.$/);
    expect(await page.locator('.layout.puzzles .turn').innerText()).toMatch(/You are Black, to move/);
    await expect.poll(() => page.locator('.layout.puzzles .board piece:not(.ghost)').count()).toBe(32);
    // the owner's own move, judged by the engine
    await drag(mirror('g7'), mirror('g6'));
    await expect.poll(() => app.threat.view.status, { timeout: 30_000 }).toBe('solved');
    await expect.poll(() => page.locator('.puzzle-says.good').innerText()).toMatch(/^g6 /);
    expect(await page.locator('.puzzle-task').innerText()).toBe('Right: that deals with it.');
    expect(await page.locator('.puzzle-tally').innerText()).toMatch(/^In your game you played\s*\S*f6: Nf6 allows checkmate with Qxf7#\.$/);
    expect(app.db.attemptsOf(id)).toMatchObject([{ result: 'solved', hints: 1, misses: 0 }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => page.locator('.layout.puzzles').innerText()).toMatch(/Nothing more to look at today\./);
    await app.onClientMessage(quiet, { type: 'threat', action: 'close' });
    await app.onClientMessage(quiet, { type: 'puzzle', action: 'close' });
  });

  it('plays a won position out against the engine until it is mate (WP 6.8)', async () => {
    const body: ConvertItem = { fen: '7k/8/6K1/8/8/8/Q7/8 w - - 0 1', chances: 100, game: { outcome: 'draw', played: 'Qb2', threw: 'Qb2' } };
    const id = app.db.saveContent('game:903#40|convert', { type: 'convert', status: 'live', source: 'game:903#40', licence: 'own', level: '400–700', gates: [gateV1Convert(body), { gate: 'V6', result: 'pass' }], body } as never);
    app.convert.refresh();
    await page.getByRole('tab', { name: /^Puzzles/ }).click();
    await page.locator('.puzzle-set', { hasText: 'Win the won game' }).click();
    await expect.poll(() => page.locator('.puzzle-task').innerText(), { timeout: 10_000 }).toBe('You are clearly winning here. Win it: the engine defends.');
    expect(app.convert.view.id).toBe(id);
    expect(await page.locator('.puzzle-side').innerText()).toMatch(/In your game you played\s*\S*b2 here, which gave the win away; the game was drawn\./);
    expect(await page.locator('.puzzle-tally').innerText()).toBe('40 of your moves left');
    // nothing from the engine while the owner plays
    expect(await page.locator('.evalbar, .puzzle-says').count()).toBe(0);
    await drag('a2', 'a8');
    await expect.poll(() => page.locator('.puzzle-says.good').innerText(), { timeout: 20_000 }).toBe('Checkmate: you won it.');
    expect(await page.locator('.puzzle-task').innerText()).toBe('Well played.');
    expect(await page.locator('.convert-moves').innerText()).toMatch(/a8#/);
    expect(app.db.attemptsOf(id)).toMatchObject([{ result: 'solved' }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => page.locator('.layout.puzzles').innerText()).toMatch(/Nothing more to play today\./);
    await app.onClientMessage(quiet, { type: 'convert', action: 'close' });
    await app.onClientMessage(quiet, { type: 'puzzle', action: 'close' });
  });

  it('the optional modes are off until switched on; then their sets appear (WP 6.10)', async () => {
    await page.getByRole('tab', { name: /^Puzzles/ }).click();
    await expect.poll(() => page.locator('.puzzle-sets').innerText()).toMatch(/Woodpecker rounds and speed runs are off: they can be switched on in Settings, under Puzzles\./);
    expect(await page.locator('.puzzle-set', { hasText: /^Streak/ }).count()).toBe(0);
    await app.onClientMessage(quiet, { type: 'setting', key: 'puzzles.speedModes', value: true });
    await app.onClientMessage(quiet, { type: 'setting', key: 'puzzles.woodpecker', value: true });
    await expect.poll(() => page.locator('.puzzle-set', { hasText: 'Timed run' }).count()).toBe(1);
    expect(await page.locator('.puzzle-set', { hasText: 'Woodpecker' }).count()).toBe(1);
    // a speed run needs the puzzle database, which this test app does not have: it says so
    await page.locator('.puzzle-set', { hasText: /^Streak/ }).click();
    await expect.poll(() => page.locator('.puzzle-side').innerText()).toMatch(/Speed runs use the Lichess puzzle database/);
    expect(app.speed.active).toBe(false);
    // Woodpecker needs puzzles already met
    await page.locator('.puzzle-set', { hasText: 'Woodpecker' }).click();
    await expect.poll(() => page.locator('.puzzle-side').innerText()).toMatch(/solve at least five first|Round \d+ is done|Woodpecker/);
    await app.onClientMessage(quiet, { type: 'setting', key: 'puzzles.speedModes', value: false });
    await app.onClientMessage(quiet, { type: 'setting', key: 'puzzles.woodpecker', value: false });
    await expect.poll(() => page.locator('.puzzle-set', { hasText: 'Woodpecker' }).count()).toBe(0);
    await app.onClientMessage(quiet, { type: 'speed', action: 'close' });
    await app.onClientMessage(quiet, { type: 'puzzle', action: 'close' });
  });

  it('the drill coach: asked on a puzzle, it answers beside the puzzle, not in the analysis thread (WP 6.11)', async () => {
    const id = app.db.saveContent('game:904#11', { type: 'puzzle_game', status: 'live', source: 'game:904#11', licence: 'own', level: '400–700', gates: [], body: { fen: '1r4k1/5ppp/8/8/8/8/3R1PPP/3R2K1 b - - 0 1', setup: 'Ra8', solution: ['Rd8+', 'Rxd8', 'Rxd8#'], themes: ['backRankMate'], kind: 'mistake' } } as never);
    await app.onClientMessage(quiet, { type: 'coach', action: 'start' });
    await page.getByRole('tab', { name: /^Puzzles/ }).click();
    await page.locator('.puzzle-set', { hasText: 'From my games' }).click();
    await expect.poll(() => app.puzzles.view.id, { timeout: 10_000 }).toBe(id);
    await expect.poll(() => app.puzzles.view.yourTurn, { timeout: 10_000 }).toBe(true);
    coach!.steps.push(async (a, ev) => {
      expect(ev).toMatchObject({ event: 'drill_ask', giveNow: 'question', puzzle: { solving: true } });
      const r = await a.tools.say({ seq: ev.seq, kind: 'question', expect: 'move', text: 'What are all your checks here?' });
      expect(r.ok).toBe(true);
    });
    await page.getByRole('button', { name: 'Ask the coach' }).click();
    await expect.poll(() => page.locator('.drill-thread').innerText(), { timeout: 20_000 }).toMatch(/What are all your checks here\?/);
    // asking counts as a hint
    expect(app.puzzles.view.hints).toBe(1);
    // the analysis board's thread does not show it
    await app.onClientMessage(quiet, { type: 'puzzle', action: 'close' });
    await page.getByRole('tab', { name: 'Analysis board' }).click();
    await page.waitForSelector('.layout:not(.puzzles) .board piece');
    expect(await page.locator('.thread').innerText()).not.toMatch(/What are all your checks here/);
    await app.onClientMessage(quiet, { type: 'coach', action: 'stop' });
  });

  it('a study: imported, a chapter opened on the board, a move added and saved back (WP 8.1)', async () => {
    await menu('Game', 'Studies…');
    await page.getByLabel('Import a PGN or a Lichess study').fill('[Event "Openings: Italian"]\n[ChapterName "Italian"]\n[Orientation "white"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 { Aims at f7. } *\n\n[Event "Openings: Against e4"]\n[ChapterName "Against e4"]\n[Orientation "black"]\n\n1. e4 e5 *');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect.poll(() => page.locator('.study-list').innerText()).toMatch(/Openings[\s\S]*Italian[\s\S]*Against e4/);
    // the Black chapter: on the board, Black at the bottom
    await page.locator('.study-chapters .chip', { hasText: 'Against e4' }).click();
    await expect.poll(() => moves()).toEqual(['e4', 'e5']);
    expect(app.session.state.orientation).toBe('black');
    // a move added on the board, saved back into the chapter
    await app.onClientMessage(quiet, { type: 'nav', to: 'end' });
    await app.onClientMessage(quiet, { type: 'move', from: 'g1', to: 'f3' });
    // the knight is drawn as a piece (figurine notation), so the text reads f3
    await expect.poll(() => moves()).toEqual(['e4', 'e5', 'f3']);
    await menu('Game', 'Studies…');
    await expect.poll(() => page.locator('.study-open').innerText()).toMatch(/On the board:\s*Openings · Against e4/);
    await page.getByRole('button', { name: 'Save the board to this chapter' }).click();
    await expect.poll(() => app.db.chapter(app.studies.view().open!.chapter)!.pgn).toMatch(/1\. e4 e5 2\. Nf3/);
    await page.keyboard.press('Escape');
    await app.onClientMessage(quiet, { type: 'study', action: 'remove', study: app.studies.view().studies[0]!.id });
  });

  it('the opening explorer: players at my level, the masters, my own games, and a move played from it (WP 8.2)', async () => {
    const pane = page.locator('.explorer');
    const rows = async () => (await pane.locator('.ex-row .ex-move').allInnerTexts()).map((t) => t.trim());
    if (app.session.state.orientation !== 'white') await app.onClientMessage(quiet, { type: 'flip' }); // an earlier test left Black at the bottom
    // the start, at the owner's level (no band yet: under 1200), from the recorded answer
    await expect.poll(() => pane.innerText()).toMatch(/players rated under 1200, rapid, classical and daily/);
    await expect.poll(() => rows()).toContain('e4');
    expect((await rows())[0]).toBe('e4');
    expect(await pane.locator('.ex-bar').first().getAttribute('aria-label')).toMatch(/^White won \d+%, \d+% drawn, Black won \d+%$/);
    expect(await pane.innerText()).toMatch(/[\d,]+ games reached this position/);
    // the masters (asked at Lichess's pace: three seconds after the last call)
    await pane.getByRole('radio', { name: 'Masters' }).click();
    await expect.poll(() => pane.innerText(), { timeout: 10_000 }).toMatch(/Masters’ games/);
    await expect.poll(() => rows(), { timeout: 10_000 }).toEqual(expect.arrayContaining(['e4', 'd4']));
    // the owner's own games, as the side at the bottom (White): what they played first
    await pane.getByRole('radio', { name: 'My games' }).click();
    await expect.poll(() => pane.innerText()).toMatch(/Your games as White/);
    await expect.poll(() => pane.innerText()).toMatch(/Your moves here/);
    expect((await rows()).length).toBeGreaterThan(0);
    // back to the owner's level; a click on a move plays it on the board, and the explorer follows
    await pane.getByRole('radio', { name: 'My level' }).click();
    await expect.poll(() => rows()).toContain('e4');
    await pane.locator('.ex-row', { has: page.locator('.ex-move', { hasText: /^e4$/ }) }).click();
    await expect.poll(() => moves()).toEqual(['e4']);
    await expect.poll(() => rows(), { timeout: 10_000 }).toEqual(expect.arrayContaining(['e5', 'd5']));
    expect((await rows())[0]).toBe('e5');
    expect(await page.locator('.opening').first().innerText()).toMatch(/King's Pawn Game/); // the name is above the moves, not repeated in the explorer
  });

  it('on a short window the moves keep their room under a long explorer table and the engine lines (seen 2026-11-17)', async () => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.engineLines', value: true });
    await app.onClientMessage(quiet, { type: 'setting', key: 'explorer.source', value: 'level' });
    try {
      await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
      await page.locator('.modal textarea').fill('[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. c4 c6 12. cxb5 axb5 13. Nc3 Bb7 14. Bg5 b4 15. Nb1 h6 16. Bh4 c5 17. dxe5 Nxe4 18. Bxe7 Qxe7 19. exd6 Qf6 20. Nbd2 1-0');
      await page.getByRole('button', { name: 'Load', exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('.moves-scroll .san').length === 39);
      // after 1.e4, where the explorer has its long table
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => page.locator('.explorer .ex-row').count(), { timeout: 10_000 }).toBeGreaterThan(5);
      await page.waitForSelector('.pane-section.engine', { timeout: 20_000 });
      const box = await page.locator('.board-side').evaluate((pane) => {
        const r = (sel: string) => pane.querySelector(sel)?.getBoundingClientRect();
        const ex = pane.querySelector('.explorer')!;
        return {
          moves: r('.moves-scroll')!.height,
          actionsBottom: r('.moves-actions')?.bottom,
          labelTop: r('.label-all')?.top,
          paneBottom: pane.getBoundingClientRect().bottom,
          explorerBottom: ex.getBoundingClientRect().bottom,
          explorerScrolls: ex.scrollHeight > ex.clientHeight,
        };
      });
      expect(box.moves).toBeGreaterThanOrEqual(100); // the moves are not squeezed to nothing
      if (box.actionsBottom !== undefined && box.labelTop !== undefined) expect(box.labelTop).toBeGreaterThanOrEqual(box.actionsBottom - 1); // "Delete from here" no longer runs over "Label every move"
      expect(box.explorerBottom).toBeLessThanOrEqual(box.paneBottom + 1); // the explorer stays inside the pane
      expect(box.explorerScrolls).toBe(true); // and its table scrolls there instead
    } finally {
      await app.onClientMessage(quiet, { type: 'setting', key: 'display.engineLines', value: false });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });

  it("the review screen: a repertoire's quarantined lines shown at the failing move, one fixed from the board, one dropped, one accepted with a note, the rest approved after the spot check (WP 8.4)", async () => {
    // quicker budgets than the app's for the test; the gates themselves are the app's
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 1_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.secondNodes', value: 2_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.closeNodes', value: 0 });
    const report = await app.repertoires.importPgn(TEST_REPERTOIRE, { name: 'Test White', colour: 'white', source: 'file:test-repertoire.pgn#1', licence: 'own', level: '400–700' });
    expect(report.quarantined).toBe(3);
    await menu('Game', 'Review content…');
    const sheet = page.locator('.content-sheet');
    const row = (text: string) => sheet.locator('.content-item', { hasText: text });
    await expect.poll(() => sheet.locator('.rep-card').innerText()).toMatch(/Test White[\s\S]*3 waiting for you[\s\S]*3 in quarantine/);
    expect(await sheet.locator('.rep-gaps').innerText()).toMatch(/After 1\.e4: [\d.]+% covered; no answer to d5/);
    // in quarantine: the three bad lines, each with its reason in words
    await sheet.getByLabel('Type').selectOption('repertoire');
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(3);
    expect(await row('2.Ke3').innerText()).toMatch(/V1 Legality: 2\.Ke3 is not a legal move after 1\.e4 Nc6/);
    expect(await row('2.Bxa6').innerText()).toMatch(/V2 Engine soundness: .*Bxa6 is not sound \(you lose a bishop/);
    expect(await row('3.Bc4').innerText()).toMatch(/V5 Consistency: after 1\.e4 d6 2\.Nf3 e5 this line plays 3\.Bc4/);
    // the gate filter
    await sheet.getByLabel('Gate').selectOption('V1');
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(1);
    await sheet.getByLabel('Gate').selectOption('any');
    // drop the illegal line
    await row('2.Ke3').getByRole('button', { name: 'Drop' }).click();
    await row('2.Ke3').getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(2);
    // accept the transposition against its gate, with a note
    await row('3.Bc4').getByRole('button', { name: 'Accept with a note…' }).click();
    await row('3.Bc4').getByLabel('Why you accept it').fill('Against 1...d6 I play Bc4 on purpose.');
    await row('3.Bc4').getByRole('button', { name: 'Accept', exact: true }).click();
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(1);
    // the unsound line on the board, at the move that failed; another move played there; the line fixed and checked again
    await row('2.Bxa6').getByRole('button', { name: 'Show on the board' }).click();
    await expect.poll(() => page.locator('.content-sheet').count()).toBe(0);
    await expect.poll(() => moves()).toEqual(['e4', 'a6']);
    expect(app.session.state.orientation).toBe('white');
    await app.onClientMessage(quiet, { type: 'move', from: 'd2', to: 'd4' });
    await expect.poll(() => moves()).toEqual(['e4', 'a6', 'd4']);
    await menu('Game', 'Review content…');
    await sheet.getByLabel('Type').selectOption('repertoire');
    await row('2.Bxa6').getByRole('button', { name: "Use the board's moves" }).click();
    await expect.poll(() => page.locator('.toast').innerText(), { timeout: 90_000 }).toMatch(/The new line passed its gates/);
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(0);
    // waiting: the three sound lines and the fixed one; the spot check, then one approval for all
    await sheet.getByRole('radio', { name: /Waiting for you/ }).click();
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(4);
    expect(await sheet.locator('.content-item', { hasText: '1.e4 a6 2.d4' }).count()).toBe(1);
    expect(await sheet.locator('.rep-sample li').count()).toBe(1);
    await sheet.getByRole('button', { name: 'Approve the 4 waiting lines' }).click();
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(0);
    await sheet.getByRole('radio', { name: /^Live/ }).click();
    await expect.poll(() => sheet.locator('.content-item').count()).toBe(5);
    expect(await row('3.Bc4').innerText()).toMatch(/Your note: Against 1\.\.\.d6 I play Bc4 on purpose\./);
    // every decision is in the log
    const logged = app.db.recentEvents('content_decision', 20).map((e) => (JSON.parse(e.data) as { action: string }).action);
    expect(logged.sort()).toEqual(['accept', 'approve_all', 'drop', 'fix']);
    // a repertoire pasted into the import form (WP 8.7): checked in the background, its card appears when the gates are done
    await sheet.locator('.rep-import summary').click();
    await sheet.getByRole('radio', { name: 'For Black' }).click();
    await sheet.getByLabel('Its name').fill('Black, pasted');
    await sheet.getByLabel('A PGN or a Lichess study link').fill('[Orientation "black"]\n\n1. e4 e5 2. Nf3 Nc6 *');
    await sheet.getByRole('button', { name: 'Check and import' }).click();
    await expect.poll(() => page.locator('.toast').innerText()).toMatch(/Checking 1 line for Black/);
    await expect.poll(() => sheet.locator('.rep-card', { hasText: 'Black, pasted' }).innerText(), { timeout: 90_000 }).toMatch(/for Black · 1 line[\s\S]*1 waiting for you/);
    await page.keyboard.press('Escape');
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 5_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.secondNodes', value: 20_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.closeNodes', value: 60_000_000 });
  });

  it('the Openings tab: a repertoire walked move by move, its replies and gaps (D9)', async () => {
    // the review screen test approved the test repertoire's lines for White
    await page.getByRole('tab', { name: /^Openings/ }).click();
    await expect.poll(() => app.mode).toBe('openings');
    await expect.poll(() => page.locator('.rep-pick', { hasText: 'Test White' }).count()).toBe(1);
    await page.locator('.rep-pick', { hasText: 'Test White' }).click();
    const walk = page.locator('.rep-walk');
    await expect.poll(() => walk.innerText()).toMatch(/Start[\s\S]*Your move\s*e4/i);
    // where the move comes from (D13): an imported repertoire says so, on the move and beside the chapters
    expect(await walk.locator('.tag').allInnerTexts()).toContain('Imported');
    expect(await page.locator('.rep-origin').innerText()).toMatch(/Imported by you[\s\S]*Words:/);
    await walk.getByRole('button', { name: 'Play it' }).click();
    // their replies prepared after 1.e4, the most played at the owner's level first (the recorded explorer answer)
    // (1...d6 is there too: the review test accepted that line with a note)
    await expect.poll(() => walk.locator('.rep-reply-move').allInnerTexts()).toEqual(['e5', 'c5', 'd6', 'a6']);
    expect(await walk.locator('.rep-reply-share').allInnerTexts()).toEqual(['65%', '5%', expect.stringMatching(/^\d+%$/), '–']);
    expect(await walk.innerText()).toMatch(/Not prepared: d5/);
    await walk.locator('.rep-reply', { hasText: /^e5/ }).click();
    await expect.poll(() => walk.innerText()).toMatch(/1\.\s*e4\s*e5[\s\S]*Your move\s*f3/i);
    // the moves walked are steps back: the first one goes back to 1.e4
    await walk.locator('.crumb').nth(1).click();
    await expect.poll(() => walk.innerText()).toMatch(/What they play/i);
    await walk.locator('.rep-reply', { hasText: /^e5/ }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect.poll(() => walk.innerText()).toMatch(/What they play/i);
  });

  it('the coach on the Openings tab: started there, it sees the walked board and answers beside it, not in the analysis thread (D12)', async () => {
    await page.getByRole('tab', { name: /^Openings/ }).click();
    await page.locator('.rep-pick', { hasText: 'Test White' }).click();
    const walk = page.locator('.rep-walk');
    await walk.getByRole('button', { name: 'Play it' }).click();
    await walk.locator('.rep-reply', { hasText: /^e5/ }).click();
    await expect.poll(() => walk.innerText()).toMatch(/1\.\s*e4\s*e5[\s\S]*Your move\s*f3/i);
    const box = page.locator('.opening-coach');
    await box.getByRole('button', { name: 'Start coach' }).click();
    await expect.poll(() => box.innerText()).toMatch(/Sees this position/);
    await expect.poll(() => !!coach).toBe(true);
    coach!.steps.push(async (a, ev) => {
      expect(ev).toMatchObject({ event: 'opening_question', walk: { reachedBy: '1.e4 e5', theRepertoireMove: 'Nf3' } });
      const r = await a.tools.say({ seq: ev.seq, kind: 'explain', text: '{m:Nf3} develops your knight.', claims: [ev.theRepertoireMove.cite] });
      expect(r.ok).toBe(true);
    });
    // a suggestion asks it in one click
    await box.getByRole('button', { name: 'Why is this move played?' }).click();
    await expect.poll(() => box.locator('.msg-coach').innerText(), { timeout: 20_000 }).toMatch(/develops your knight/);
    expect(await box.locator('.msg-owner').innerText()).toBe('Why is this move played?');
    // the analysis board's thread does not show it
    await page.getByRole('tab', { name: 'Analysis board' }).click();
    await page.waitForSelector('.layout:not(.puzzles) .board piece');
    expect(await page.locator('.thread').innerText()).not.toMatch(/develops your knight/);
    await app.onClientMessage(quiet, { type: 'coach', action: 'stop' });
  });

  it('Practice: an opening picked there stays there and is drilled as whole lines, asked before anything is shown (D14, WP 8.20)', async () => {
    await page.getByRole('tab', { name: /^Openings/ }).click();
    await page.getByRole('radio', { name: 'Practice' }).click();
    // a click on the opening chooses it, and the Practice view stays
    await page.locator('.practice-pick .rep-pick', { hasText: 'Test White' }).first().click();
    const setupPane = page.locator('.practice-setup');
    await expect.poll(() => setupPane.innerText()).toMatch(/Test White[\s\S]*You play White[\s\S]*0 of \d+ lines learned/);
    expect(await page.getByRole('radio', { name: 'Practice' }).getAttribute('aria-checked')).toBe('true');
    await setupPane.getByRole('button', { name: 'Start' }).click();
    const run = page.locator('.opening-card.run');
    await expect.poll(() => app.openings.view.status).toBe('ask');
    await expect.poll(() => run.innerText()).toMatch(/Practising\s*Test White[\s\S]*Your move\?/i);
    // asked first: the move is nowhere, on the page or in what the server sent
    expect(await run.innerText()).not.toMatch(/e4/);
    expect(app.openings.view.move).toBeUndefined();
    // a wrong move is put back and tried again
    await drag('a2', 'a3');
    await expect.poll(() => run.innerText()).toMatch(/Not a3\. Try once more\./);
    await run.getByRole('button', { name: 'Hint' }).click();
    await expect.poll(() => run.innerText()).toMatch(/Move this piece\./);
    await run.getByRole('button', { name: 'Show me' }).click();
    await expect.poll(() => run.innerText()).toMatch(/The move is e4: play it\./);
    await drag('e2', 'e4');
    await run.getByRole('button', { name: 'Continue' }).click();
    // the app plays their move, and the next of mine is asked: every one is played, and the line ends
    for (let i = 0; i < 12; i++) {
      await expect.poll(() => ['ask', 'done'].includes(app.openings.view.status), { timeout: 10_000 }).toBe(true);
      const v = app.openings.view;
      if (v.status === 'done') break;
      const card = app.db.getContent(v.id!) as unknown as { body: { move: { uci: string } } };
      await drag(card.body.move.uci.slice(0, 2), card.body.move.uci.slice(2, 4));
      await expect.poll(() => app.openings.view.line.length !== v.line.length || app.openings.view.status === 'done', { timeout: 10_000 }).toBe(true);
    }
    await expect.poll(() => run.innerText()).toMatch(/Line done: \d of \d right first time\.[\s\S]*To practise:\s*e4/);
    await run.getByRole('button', { name: 'Next line' }).click();
    await expect.poll(() => app.openings.view.status).toBe('ask');
    // back to the choice
    await run.getByRole('button', { name: 'Change' }).click();
    await expect.poll(() => setupPane.count()).toBe(1);
    // the repertoire view and back: the choice is kept
    await page.getByRole('radio', { name: 'Repertoire' }).click();
    await page.getByRole('radio', { name: 'Practice' }).click();
    await expect.poll(() => setupPane.innerText()).toMatch(/Test White/);
    await app.onClientMessage(quiet, { type: 'opening', action: 'close' });
  });

  it('the opening drill: a new card shown on the board and played, the replies prepared after it, then the next card (WP 8.8)', async () => {
    // the review screen test approved the test repertoire's lines: they are the cards; the drill is the Openings tab's Practice
    await page.getByRole('tab', { name: /^Openings/ }).click();
    await page.getByRole('radio', { name: 'Practice' }).click();
    await page.locator('.practice-pick .rep-pick', { hasText: 'Test White' }).first().click();
    await page.getByRole('radio', { name: 'Single positions' }).click();
    await page.getByRole('radio', { name: 'Show me first' }).click();
    await expect.poll(() => app.settings.get('openings.newMoves')).toBe('show');
    // a position already met in the lines would be asked: this one is new
    await page.locator('.practice-setup').getByRole('button', { name: 'Start' }).click();
    const card = page.locator('.opening-card');
    await expect.poll(() => card.innerText()).toMatch(/A new position: here you play the move shown/);
    const first = app.openings.view;
    expect(first.status).toBe('learn');
    expect(first.you).toBe('white');
    // the move is drawn on the board; a different move is put back
    await drag('a2', 'a3');
    await expect.poll(() => app.openings.view.tries).toBeGreaterThan(first.tries);
    expect(app.openings.view.status).toBe('learn');
    await drag(first.move!.from, first.move!.to);
    await expect.poll(() => app.openings.view.status).toBe('right');
    await expect.poll(() => card.innerText()).toMatch(/^Right\./m);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect.poll(() => app.openings.view.id).not.toBe(first.id);
    expect(['learn', 'ask']).toContain(app.openings.view.status);
    await app.onClientMessage(quiet, { type: 'opening', action: 'close' });
    await app.onClientMessage(quiet, { type: 'setting', key: 'openings.drill', value: 'lines' });
    await app.onClientMessage(quiet, { type: 'setting', key: 'openings.newMoves', value: 'ask' });
  });

  it('chapters: approved one at a time, walked to on the Openings tab, drilled alone; then the repertoire removed (D11, WP 8.13–8.15)', async () => {
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 1_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.secondNodes', value: 2_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.closeNodes', value: 0 });
    const pgn = '[Event "Two: Against 1...d5"]\n[ChapterName "Against 1...d5"]\n[Orientation "white"]\n\n1. Nf3 d5 2. b3 Nf6 3. Bb2 *\n\n[Event "Two: Against 1...Nf6"]\n[ChapterName "Against 1...Nf6"]\n[Orientation "white"]\n\n1. Nf3 Nf6 2. b3 g6 3. Bb2 *';
    const report = await app.repertoires.importPgn(pgn, { name: 'Two chapters', colour: 'white', source: 'file:two.pgn#1', licence: 'own', level: '400–700' });
    expect(report.quarantined).toBe(0);
    const id = report.id;
    // the review screen: the chapters, and one of them approved
    await menu('Game', 'Review content…');
    const card = page.locator('.content-sheet .rep-card', { hasText: 'Two chapters' });
    await card.locator('.rep-chapters summary').click();
    await expect.poll(() => card.locator('.rep-chapters tbody tr').count()).toBe(2);
    await card.locator('.rep-chapters tr', { hasText: 'Against 1...d5' }).getByRole('button', { name: 'Approve this chapter' }).click();
    await expect.poll(() => card.locator('.rep-counts').innerText()).toMatch(/1 live[\s\S]*1 waiting for you/);
    await page.keyboard.press('Escape');
    // the Openings tab: the chapters listed; a click walks to where one starts
    await page.getByRole('tab', { name: /^Openings/ }).click();
    await page.getByRole('radio', { name: 'Repertoire' }).click();
    await page.locator('.rep-pick', { hasText: 'Two chapters' }).click();
    const chapters = page.locator('.rep-chapter-list');
    await expect.poll(() => chapters.innerText()).toMatch(/Against 1\.\.\.d5[\s\S]*Against 1\.\.\.Nf6/);
    await chapters.locator('.rep-pick', { hasText: 'Against 1...Nf6' }).click();
    await expect.poll(() => page.locator('.rep-walk').innerText()).toMatch(/1\.\s*f3\s*f6[\s\S]*Chapter\s*Against 1\.\.\.Nf6[\s\S]*Your move\s*b3/i);
    // the drill kept to the approved chapter: its first new card
    await page.getByRole('radio', { name: 'Practice' }).click();
    const pick = page.locator('.practice-pick');
    await pick.locator('.rep-pick', { hasText: 'Two chapters' }).click();
    // the chapter that waits for a yes says so, and the yes is one click away
    await pick.locator('.rep-pick', { hasText: 'Against 1...Nf6' }).click();
    await expect.poll(() => page.locator('.practice-setup').innerText()).toMatch(/This line has passed every check\. It needs your yes[\s\S]*Approve it and start/);
    await pick.locator('.rep-pick', { hasText: 'Against 1...d5' }).click();
    await expect.poll(() => app.openings.view.scope).toEqual({ repertoire: id, chapters: ['Against 1...d5'] });
    await expect.poll(() => page.locator('.practice-setup').innerText()).toMatch(/0 of 1 line learned/);
    await page.locator('.practice-setup').getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => app.openings.view.status).toBe('ask');
    expect(app.openings.view).toMatchObject({ repertoire: 'Two chapters', chapter: 'Against 1...d5', line: [], run: { why: 'new', total: 3 } });
    await expect.poll(() => page.locator('.under-board .turn').innerText()).toMatch(/Two chapters\s*· Against 1\.\.\.d5/);
    await app.onClientMessage(quiet, { type: 'opening', action: 'scope', repertoire: null });
    // removed for good, from the review screen, logged
    await menu('Game', 'Review content…');
    await card.getByRole('button', { name: 'Remove this repertoire…' }).click();
    await card.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => page.locator('.content-sheet .rep-card', { hasText: 'Two chapters' }).count()).toBe(0);
    expect(app.db.repertoire(id)).toBeUndefined();
    expect(app.db.recentEvents('repertoire_removed', 1)).toHaveLength(1);
    await page.keyboard.press('Escape');
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 5_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.secondNodes', value: 20_000_000 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'repertoire.closeNodes', value: 60_000_000 });
  });

  it('the Endgames tab: the ladder, a position played against the tablebases, the move that kept it (F2)', async () => {
    // at server start the pack is gated after the engine check; here it is run by hand, on a small budget
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 1_000_000 });
    await app.checkEndgames();
    await app.onClientMessage(quiet, { type: 'setting', key: 'content.gateNodes', value: 5_000_000 });
    await page.getByRole('tab', { name: /^Endgames/ }).click();
    await expect.poll(() => app.mode).toBe('endgames');
    await expect.poll(() => page.locator('.eg-pick:not(.eg-random)').count()).toBe(13);
    expect((await page.locator('.eg-topic-name').allTextContents())[0]).toBe('Queen and king against king');
    await page.locator('.eg-pick', { hasText: 'Their king in the corner' }).click();
    const side = page.locator('.eg-side');
    await expect.poll(() => side.innerText()).toMatch(/Queen and king against king · Their king in the corner[\s\S]*White to play: give mate\./);
    // Qc7 is stalemate: held back once with a question (I8); played again, the go ends there, with the move that kept the win
    await drag('c5', 'c7');
    await expect.poll(() => page.locator('.puzzle-says').innerText()).toMatch(/^Wait\. After Qc7, is their king in check/);
    expect(app.endgames.view.fen).toBe('k7/8/1K6/2Q5/8/8/8/8 w - - 0 1');
    await drag('c5', 'c7');
    await expect.poll(() => page.locator('.puzzle-says').innerText()).toBe('Qc7 lets the win go: stalemate.');
    expect(await side.innerText()).toMatch(/The move that kept it:/);
    await page.getByRole('button', { name: 'Try that move again' }).click();
    await expect.poll(() => app.endgames.view.status).toBe('playing');
    expect(app.endgames.view.fen).toBe('k7/8/1K6/2Q5/8/8/8/8 w - - 0 1');
    // the page too: the verdict gone, the queen back on c5 (the server is ahead of the page; seen 2026-11-25)
    await expect.poll(() => page.locator('.puzzle-says').count()).toBe(0);
    await drag('c5', 'c8');
    await expect.poll(() => page.locator('.puzzle-says').innerText()).toBe('Checkmate. Well played.');
    // ticked on the ladder
    await expect.poll(() => page.locator('.eg-pick', { hasText: 'Their king in the corner' }).locator('.eg-mark.solved').count()).toBe(1);
    // a new position for the rook mate (PLAN 9.3): made at random, checked by the tablebases, then played
    expect(await page.locator('.eg-random').count()).toBe(3);
    await page.locator('.eg-topic', { hasText: 'Rook and king against king' }).locator('.eg-random').click();
    await expect.poll(() => app.endgames.view.position?.random).toBe('rook');
    expect(app.endgames.view).toMatchObject({ status: 'playing', you: 'white' });
    await expect.poll(() => side.innerText()).toMatch(/Rook and king against king · A new position[\s\S]*White to play: give mate\./);
    // no idea is written for a random start, and the coach is off: neither button is offered
    expect(await page.getByRole('button', { name: 'Show the idea' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Ask the coach' }).count()).toBe(0);
    await app.onClientMessage(quiet, { type: 'endgame', action: 'close' });
  });

  it('the Lessons tab: an example walked through, a problem solved, a model game that asks for a move, and the board-vision drills (F1, F5, I5, F7)', async () => {
    // the gates over the pack are its own test (lessons.engine.test.ts): here one lesson and one game are simply live
    const l = app.lessonPack.lessons().find((x) => x.id === 'opening-principles')!;
    const g = app.lessonPack.games().find((x) => x.id === 'legal-saint-brie')!;
    const live = (type: string, body: object) => ({ type, status: 'live', source: 'file:content/lessons.json', licence: 'project', level: '400–700', engine: 'test', gates: [], body }) as never;
    for (const [n, step] of l.steps.entries()) {
      if (step.kind === 'worked_example' || step.kind === 'endgame') continue;
      for (const [i, p] of (step.problems ?? []).entries()) app.db.saveContent(problemKey(l.id, n, i), live('lesson_problem', { ...problemPuzzle(p, l.motif), free: p.free, ask: p.ask }));
    }
    app.db.saveContent(`lesson:${l.id}`, live('lesson', { ...l, order: 0, fen: START_FEN }));
    app.db.saveContent(`model_game:${g.id}`, live('model_game', { ...g, order: 0, fen: START_FEN }));
    app.lessons.refresh();
    await page.getByRole('tab', { name: 'Lessons' }).click();
    await expect.poll(() => app.mode).toBe('lessons');
    const step = page.locator('.lesson-step');
    const start = async (title: string) => page.locator('.eg-pick', { hasText: title }).first().click();

    // the worked example: its words change with the moves, by the button and by the arrow keys
    await start(l.title);
    await expect.poll(() => step.innerText()).toContain(l.title);
    const first = await step.innerText();
    await page.getByRole('button', { name: 'Next move' }).click();
    await expect.poll(() => app.lessons.view.fen).toMatch(/^rnbqkbnr\/pppppppp\/8\/8\/4P3/);
    await expect.poll(() => step.innerText()).not.toBe(first);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => app.lessons.view.fen).toMatch(/^rnbqkbnr\/pppp1ppp\/8\/4p3\/4P3/);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => app.lessons.view.fen).toMatch(/^rnbqkbnr\/pppppppp\/8\/8\/4P3/);

    // the last step: castling is asked for and played; the answer is nowhere on the page before that
    await page.locator('.lesson-steps button').nth(3).click();
    await expect.poll(() => step.innerText()).toMatch(/which job is left\?/);
    expect(await step.innerText()).not.toMatch(/O-O|castl/i);
    await drag('e1', 'g1');
    await expect.poll(() => app.lessons.view.phase, { timeout: 30_000 }).toBe('right');
    await expect.poll(() => page.locator('.lessons-tab .puzzle-says.good').count()).toBeGreaterThan(0);

    // the model game stops at its marked move and waits for it
    await start(g.title);
    await expect.poll(() => step.innerText()).toContain('Legall de Kermeur');
    for (let i = 0; i < 40 && app.lessons.view.phase !== 'solve'; i++) {
      await page.keyboard.press('ArrowRight');
      await sleep(60);
    }
    expect(app.lessons.view.phase).toBe('solve');
    const waits = app.lessons.view.fen;
    await page.keyboard.press('ArrowRight');
    await sleep(200);
    expect(app.lessons.view.fen).toBe(waits);

    // find the square: the square asked for is clicked, and it counts
    await start('Find the square');
    const asked = await page.locator('.puzzle-task .vision-square').innerText();
    await page.locator(`[data-square="${asked}"]`).click();
    await expect.poll(() => page.locator('.vision-score .good').innerText()).toMatch(/1/);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    // knight hops: every square, no more, checked together
    await start('Knight hops');
    const from = await page.locator('.puzzle-task .vision-square').innerText();
    const hops = legalMoves(mustPosition(`${knightAlone(from)} w - - 0 1`)).filter((m) => m.from === from).map((m) => m.to);
    for (const q of hops) await page.locator(`[data-square="${q}"]`).click();
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect.poll(() => page.locator('.lessons-tab .puzzle-says.good').count()).toBe(1);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
  });

  it('the Today tab: a short session from its plan to the summary and the note, with the host beside it, and the next visit remembers it (F3, F8, G4; WP 11.1, 11.2)', async () => {
    // one lost game not looked at and one puzzle from the owner's games: that is the plan
    const game = app.db.addGame({ site: 'chesscom', siteId: 'today-1', white: 'OwnerChessCom', black: 'rival_today', whiteRating: 500, blackRating: 510, you: 'white', result: '0-1', ending: 'resign', timeClass: 'rapid', timeControl: '900+10', rated: true, playedAt: new Date(Date.now() - 86_400_000).toISOString(), pgn: '[White "OwnerChessCom"]\n[Black "rival_today"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 0-1', moves: ['e4', 'e5', 'Nf3', 'Nc6'] } as never) && app.db.findGame('chesscom', 'today-1')!;
    app.today.dismiss();
    await page.getByRole('tab', { name: 'Today' }).click();
    await expect.poll(() => app.mode).toBe('today');
    const main = page.locator('.today-main');
    await expect.poll(() => page.locator('.plan').count()).toBeGreaterThanOrEqual(2);
    expect(await main.innerText()).toMatch(/against rival_today, lost/);
    // the time is a setting: less of it, shorter plans
    await page.locator('.today-time').getByText('15 min').click();
    await expect.poll(() => app.settings.get('study.minutes')).toBe(15);

    // the host answers a question about the plan, without the label of a chess lesson (its greeting: today.engine.test.ts)
    await app.onClientMessage(quiet, { type: 'setting', key: 'study.greet', value: false });
    await app.onClientMessage(quiet, { type: 'coach', action: 'start' });
    coach!.steps.push(async (a, ev) => void (await a.tools.say({ seq: ev.seq, kind: 'general', text: 'Today starts with the game you lost.', claims: [] })));
    await page.locator('.ask textarea').fill('What first?');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.msg-coach').last().innerText()).toMatch(/starts with the game you lost/);
    expect(await page.locator('.msg-coach').last().innerText()).not.toMatch(/General chess knowledge|not checked/i);

    // the session: its bar leads from tab to tab
    const plan = app.today.view().plans.find((p) => p.steps[0]!.kind === 'review')!;
    await page.locator('.plan', { hasText: plan.name }).getByRole('button', { name: /^Start/ }).click();
    const bar = page.locator('.session-bar');
    await expect.poll(() => bar.innerText()).toMatch(new RegExp(`Step 1 of ${plan.steps.length}[\\s\\S]*rival_today`));
    expect(app.session.state.game?.id).toBe(game);
    await page.getByRole('button', { name: 'Skip', exact: true }).click(); // the owner's own review, this time left out
    for (let i = 1; i < plan.steps.length; i++) {
      await bar.getByRole('button', { name: 'Next step' }).click();
      await expect.poll(() => bar.innerText()).toMatch(new RegExp(`Step ${i + 1} of`));
      expect(app.mode).not.toBe('today');
    }
    await bar.getByRole('button', { name: /^(Enough for today|Finish)/ }).first().click();
    await expect.poll(() => app.mode).toBe('today');
    const over = page.locator('.today-session');
    await expect.poll(() => over.innerText()).toMatch(/Done for today/);
    expect(await bar.count()).toBe(0);
    await page.getByLabel('A note for next time').fill('Look for their checks first.');
    await page.getByRole('button', { name: 'Show me the plans again' }).click();
    await expect.poll(() => page.locator('.today-last').innerText()).toMatch(/Your note: Look for their checks first\./);
    await app.onClientMessage(quiet, { type: 'setting', key: 'study.minutes', value: 30 });
    await app.onClientMessage(quiet, { type: 'setting', key: 'study.greet', value: true });
    app.db.deleteGame(game as number);
  });

  it('a backup made in the settings window, looked into, asked to be restored, and called off (WP 12.2)', async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Backup' }).click();
    await page.getByRole('button', { name: 'Back up now' }).click();
    const list = page.locator('.backup-list li');
    await expect.poll(() => list.count()).toBe(1);
    expect(app.backups.files()).toHaveLength(1);
    await list.first().getByRole('button', { name: /^Restore the backup of/ }).click();
    await expect.poll(() => page.locator('.backup-look').innerText()).toMatch(/It has [\d,]+ games? and [\d,]+ answers?/);
    await page.getByRole('button', { name: 'Restore at the next start' }).click();
    await expect.poll(() => page.locator('.backup-note').innerText()).toMatch(/is restored when the server starts again/);
    await page.getByRole('button', { name: 'Do not restore it' }).click();
    await expect.poll(() => page.locator('.backup-note').count()).toBe(0);
    expect(app.backups.view().pending).toBeUndefined();
    await page.keyboard.press('Escape');
  });

  it('five pieces or fewer on the analysis board: every move with its exact result, and off as a setting (I8)', async () => {
    await page.getByRole('button', { name: 'Load PGN / FEN' }).click();
    await page.locator('.modal textarea').fill('k7/8/1K6/2Q5/8/8/8/8 w - - 0 1');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    const pane = page.locator('.tablebase');
    await expect.poll(() => pane.innerText(), { timeout: 30_000 }).toMatch(/White to move: a win with best play/);
    expect(await page.locator('.tb-group.draw').innerText()).toMatch(/c7 stalemate/);
    // a click plays the move: checkmate, and a finished game has nothing left to look up
    await page.locator('.tb-group.win .tb-move').first().click();
    await expect.poll(() => mustPosition(focusFen()).isCheckmate()).toBe(true);
    await expect.poll(() => pane.count()).toBe(0);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => pane.count()).toBe(1);
    await pane.getByRole('button', { name: 'Hide' }).click();
    await expect.poll(() => pane.count()).toBe(0);
    expect(app.settings.get('tablebase.show')).toBe(false);
  });

  it('a game against the repertoire: where it left, what the repertoire plays there; results per line on My games (WP 8.10)', async () => {
    // the review screen test approved the test repertoire for White (1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 …)
    await page.getByRole('tab', { name: /^My games/ }).click();
    await page.getByLabel('A PGN, or a link to a game').fill('[White "OwnerLichess"]\n[Black "rival_rep"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6 dxc6 5. O-O 1-0');
    await page.getByRole('button', { name: 'Add and open' }).click();
    await expect.poll(() => app.mode).toBe('analysis');
    const note = page.locator('.rep-game');
    await expect.poll(() => note.innerText()).toMatch(/You left it at 4\.\s*xc6: your repertoire plays\s*a4 here\./);
    expect(await note.innerText()).toMatch(/Line: 1\.e4 e5 2\.Nf3 Nc6 3\.Bb5 a6 4\.Ba4/);
    // the move it left at, on the board
    await note.getByRole('button', { name: 'Go to the move' }).click();
    await expect.poll(() => app.session.state.tree.nodes[app.session.state.focus]!.fen).toBe('r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4');
    // My games: the results per line
    await page.getByRole('tab', { name: /^My games/ }).click();
    await expect.poll(() => page.locator('.rep-stats').innerText()).toMatch(/Your openings[\s\S]*you left it \d+ times?[\s\S]*1\.e4 e5 2\.Nf3 Nc6 3\.Bb5 a6 4\.Ba4[\s\S]*as White: \d+ games?, won \d+/);

    // a game where they left it: their move, and the engine's after it, added to the repertoire through every gate
    // (the engine speaks on a new game only after the owner's own review, D56: off for this one)
    await app.onClientMessage(quiet, { type: 'setting', key: 'review.ownFirst', value: false });
    await page.getByLabel('A PGN, or a link to a game').fill('[White "OwnerLichess"]\n[Black "rival_add"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 f6 3. Nxe5 1-0');
    await page.getByRole('button', { name: 'Add and open' }).click();
    await expect.poll(() => app.mode).toBe('analysis');
    await expect.poll(() => note.innerText(), { timeout: 30_000 }).toMatch(/They left it at 2\.\.\.\s*f6[\s\S]*Next time, the engine's move after theirs is/);
    const gameId = app.session.state.game!.id;
    await note.getByRole('button', { name: 'Add to my repertoire' }).click();
    await expect.poll(() => page.locator('.toast').allInnerTexts(), { timeout: 240_000 }).toContainEqual(expect.stringMatching(/^Added/));
    const rep = app.db.repertoires().find((r) => r.name === 'Test White')!.id;
    const added = app.db.repertoireItems<RepLine>(rep).find((x) => x.body.added);
    expect(added!.body.moves.slice(0, 4)).toEqual(['e4', 'e5', 'Nf3', 'f6']);
    expect(added!.body.moves).toHaveLength(5);
    expect(added!.body.added!.game).toBe(gameId);
    // it waits for the owner (or is held back with its reason): never live by itself
    expect(['machine-verified', 'quarantined']).toContain(added!.status);
    await app.onClientMessage(quiet, { type: 'setting', key: 'review.ownFirst', value: true });
  }, 360_000);

  it('the material beside the board: the pieces each side has taken, +N for the side ahead, and off as a setting (I17)', async () => {
    if (app.session.state.orientation !== 'white') await app.onClientMessage(quiet, { type: 'flip' });
    for (const [from, to] of [['e2', 'e4'], ['d7', 'd5'], ['e4', 'd5']] as const) await app.onClientMessage(quiet, { type: 'move', from, to });
    const white = page.locator('.material-strip.white');
    await expect.poll(() => white.getAttribute('aria-label')).toBe('White has taken 1 piece, and is 1 point ahead');
    expect(await white.locator('.material-plus').innerText()).toBe('+1');
    expect(await page.locator('.material-strip.black').getAttribute('aria-label')).toBe('Black has taken nothing');
    // White's strip is at the bottom, beside White's side of the board
    const boardBox = (await page.locator('.board').first().boundingBox())!;
    expect((await white.boundingBox())!.y).toBeGreaterThan(boardBox.y + boardBox.height - 2);
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.material', value: 'off' });
    await expect.poll(() => page.locator('.material-strip').count()).toBe(0);
    await app.onClientMessage(quiet, { type: 'setting', key: 'display.material', value: 'captured' });
  });

  it('never logged an error in the browser console', () => {
    expect(errors).toEqual([]);
  });
});
