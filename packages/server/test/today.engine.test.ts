// PLAN WP 11.1–11.4, 11.6: the Today tab in the whole app, with a scripted host. Real Stockfish (the
// lesson, the puzzles and the review the steps open run on it).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CoachMessage, ServerMsg, TodayView } from '@chess-coach/core';
import { App } from '../src/app.ts';
import type { CoachTransport, TransportEvents } from '../src/coach/transport.ts';
import { config } from '../src/config.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Step = (app: App, event: Record<string, any>) => Promise<void>;
class ScriptedCoach implements CoachTransport {
  running = false;
  steps: Step[] = [];
  seen: Record<string, any>[] = [];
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
    this.seen.push(event);
    const step = this.steps.shift();
    void (async () => {
      await sleep(5);
      if (step) await step(this.app, event);
      this.events.result({ isError: false, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, apiMs: 1 });
    })();
  }
}

describe('the Today tab (scripted host, real engine)', () => {
  let dir: string;
  let app: App;
  const coaches: ScriptedCoach[] = [];
  const messages: CoachMessage[] = [];
  const toasts: string[] = [];
  let view: TodayView | null = null;
  const client = {
    send: (m: ServerMsg) => {
      if (m.type === 'coach_msg') messages.push(m.message);
      if (m.type === 'today') view = m.view;
      if (m.type === 'toast') toasts.push(m.text);
    },
  };
  const send = (m: Parameters<App['onClientMessage']>[1]) => app.onClientMessage(client, m);
  const until = async (test: () => boolean, what: string, ms = 30_000) => {
    const t0 = Date.now();
    while (!test()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`);
      await sleep(20);
    }
  };
  /** a game of the owner's as the import stores it, lost some minutes ago (or won) */
  const played = (id: string, minutesAgo: number, result: '0-1' | '1-0' = '0-1') => {
    app.db.addGame({ site: 'chesscom', siteId: id, white: 'OwnerChessCom', black: `rival-${id}`, whiteRating: 500, blackRating: 510, you: 'white', result, ending: 'resign', timeClass: 'rapid', timeControl: '900+10', rated: true, playedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), pgn: `[White "OwnerChessCom"]\n[Black "rival-${id}"]\n[Result "${result}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 ${result}`, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'] } as never);
    return app.db.findGame('chesscom', id)!;
  };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cc-today-app-'));
    app = new App({
      repoRoot: config.repoRoot,
      dataDir: dir,
      stockfish: config.stockfish,
      syzygy: config.syzygy,
      claudePath: 'unused',
      openingsDir: config.openingsDir,
      mcpUrl: 'http://127.0.0.1:1/mcp',
      cloud: null,
      puzzleNoDelay: true,
      makeTransport: (events) => {
        const coach = new ScriptedCoach(events);
        coach.app = app;
        coaches.push(coach);
        return coach;
      },
    });
    app.engine.signature = 'today-test';
    app.addClient(client);
    await send({ type: 'setting', key: 'review.auto', value: false });
  });
  afterAll(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('greets once a day, answers from the brief with no board to speak of, and says a word at the end', async () => {
    const puzzle = app.db.saveContent('game:900#11', { type: 'puzzle_game', status: 'live', source: 'game:900#11', licence: 'own', level: '400–700', gates: [], body: { fen: '1r4k1/5ppp/8/8/8/8/3R1PPP/3R2K1 b - - 0 1', setup: 'Ra8', solution: ['Rd8+', 'Rxd8', 'Rxd8#'], themes: ['backRankMate'], kind: 'mistake' } } as never);
    const lost = played('g1', 60 * 24 * 3);
    await send({ type: 'library', action: 'remove', id: played('gone', 60 * 24 * 9) }); // the library has changed: the plans are made again
    await send({ type: 'mode', mode: 'today' });
    expect(view!.plans[0]!.steps.map((s) => s.kind)).toEqual(['review', 'puzzles']);

    await send({ type: 'coach', action: 'start' });
    const host = coaches.at(-1)!;
    await until(() => host.seen.length === 1, 'the greeting');
    expect(host.seen[0]).toMatchObject({ event: 'session_hello', mode: 'today', about: { afterLosses: null } });
    expect(host.seen[0]!.about.plans.map((p: { suggested: boolean }) => p.suggested)).toEqual([true, false]);
    // coming in again the same day: nothing more is said
    await send({ type: 'mode', mode: 'games' });
    await send({ type: 'mode', mode: 'today' });
    await sleep(150);
    expect(coaches.flatMap((c) => c.seen).filter((e) => e.event === 'session_hello')).toHaveLength(1);

    // a question: the plan is what it answers from; a claim about a board, a number with a decimal and a percent are refused
    const tried: boolean[] = [];
    coaches.at(-1)!.steps.push(async (a, ev) => {
      expect(ev).toMatchObject({ event: 'session_question', ownerSaid: 'What first?' });
      expect(await a.tools.get_facts({})).toMatchObject({ ok: false });
      tried.push((await a.tools.say({ seq: ev.seq, kind: 'general', text: 'You hang 0.8 pieces a game.', claims: [] })).ok);
      tried.push((await a.tools.say({ seq: ev.seq, kind: 'general', text: 'First go through the game you lost.', claims: [] })).ok);
    });
    await send({ type: 'ask', text: 'What first?' });
    await until(() => tried.length === 2, 'the answer');
    expect(tried).toEqual([false, true]);
    expect(messages.filter((m) => m.today).map((m) => m.from)).toEqual(['owner', 'coach']);

    // the session: the lost game on the analysis board, then the puzzles; its own coach on each tab
    await send({ type: 'today', action: 'start', plan: view!.plans[0]!.id });
    expect(app.mode).toBe('analysis');
    expect(app.session.state.game?.id).toBe(lost);
    await send({ type: 'own_review', action: 'skip' } as never);
    await send({ type: 'today', action: 'next' });
    expect(app.mode).toBe('puzzles');
    await until(() => app.puzzles.view.id === puzzle, 'the puzzle on the board');
    await send({ type: 'today', action: 'stop' });
    expect(app.mode).toBe('today');
    await until(() => coaches.at(-1)!.seen.some((e) => e.event === 'session_done'), 'the word at the end');
    expect(coaches.at(-1)!.seen.find((e) => e.event === 'session_done')!.about.session).toMatchObject({ status: 'over' });
    await send({ type: 'coach', action: 'stop' });
  });

  it('two losses that have just come in are said once, and the plans leave games out', async () => {
    await send({ type: 'today', action: 'dismiss' });
    await send({ type: 'mode', mode: 'games' });
    played('g2', 40);
    played('g3', 10);
    toasts.length = 0;
    await send({ type: 'library', action: 'remove', id: played('gone2', 60 * 24 * 9) });
    expect(toasts.filter((t) => /2 losses in a row/.test(t))).toHaveLength(1);
    await send({ type: 'library', action: 'remove', id: played('gone3', 60 * 24 * 9) });
    expect(toasts.filter((t) => /losses in a row/.test(t))).toHaveLength(1);
    expect(view!.tilt).toMatchObject({ losses: 2 });
    expect(view!.plans.flatMap((p) => p.steps).some((s) => s.kind === 'play')).toBe(false);
    // read, and gone; switched off, it is never said
    await send({ type: 'today', action: 'tilt_seen' });
    expect(view!.tilt).toBeUndefined();
  });

  it('a preset put on can be taken off again', async () => {
    const before = app.settings.get('coach.askFirst');
    await send({ type: 'setting', key: 'coach.askFirst', value: !before });
    await send({ type: 'preset', id: 'default' });
    expect(app.settings.get('coach.askFirst')).toBe(before);
    await send({ type: 'preset_undo' });
    expect(app.settings.get('coach.askFirst')).toBe(!before);
    await send({ type: 'setting', key: 'coach.askFirst', value: before });
  });
});
