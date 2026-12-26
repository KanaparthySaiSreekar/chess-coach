import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanInput, PlanStep, RecentGame } from '@chess-coach/core';
import { Db } from '../src/db.ts';
import { PRESETS, Settings } from '../src/settings.ts';
import { TodayService } from '../src/today.ts';

// PLAN WP 11.2, 11.4–11.6: a session from its plan to its note, what counts as done, the reminder after
// losses, and a preset put back. No engine and no page; the steps are opened by a stand-in.

const waiting: Omit<PlanInput, 'minutes' | 'playShare' | 'tilt'> = {
  due: { puzzles: 3, openings: 0, endgames: 0 },
  newPuzzles: 0,
  newOpenings: 0,
  newEndgames: 0,
  drills: { safety: 0, threat: 0 },
  lesson: { id: 9, title: 'The fork', why: 'Next in your path.' },
};

describe('the guided session', () => {
  let dir: string;
  let db: Db;
  let t: TodayService;
  let opened: PlanStep[];
  let home: number;
  let ended: number;
  let games: RecentGame[];
  let now: number | undefined;
  const make = () =>
    new TodayService({
      db,
      now: () => now ?? Date.now(),
      minutes: () => 20,
      playShare: () => 0,
      streak: () => ({ style: 'weekly', target: 3 }),
      tilt: () => 2,
      slowNudge: () => true,
      waiting: () => waiting,
      games: () => games,
      profileGames: () => [],
      ratings: () => [],
      settingName: (key, value) => (key === 'accounts.lichess' ? null : { label: key, value: String(value) }),
      open: async (step) => (opened.push(step), null),
      home: () => void home++,
      onChange: () => {},
      onEnd: () => void ended++,
    });
  const answer = (n: number, type = 'puzzle_game') => {
    for (let i = 0; i < n; i++) {
      const id = db.saveContent(`${type}:${i}`, { type, status: 'live', source: 'x', licence: 'own', level: 'x', gates: [], body: {} } as never);
      db.addAttempt({ contentId: id, result: 'solved', hints: 0, misses: 0, ms: 1000, again: false });
    }
    db.logEvent('puzzle', {});
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cc-today-'));
    db = new Db(path.join(dir, 'app.sqlite'));
    [opened, home, ended, games, now] = [[], 0, 0, [], undefined];
    t = make();
    db.onEvent = (type) => t.touched(type);
  });
  afterEach(() => {
    vi.useRealTimers();
    t.dispose();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('goes through a plan: opens each step, counts what is done, ends with a summary and a note that is there next time', async () => {
    expect(t.view().plans[0]!.steps.map((s) => s.kind)).toEqual(['puzzles', 'lesson']);
    await t.start('mix');
    expect(opened.map((s) => s.kind)).toEqual(['puzzles']);
    expect(t.view()).toMatchObject({ plans: [], session: { status: 'running', index: 0, ready: false } });
    answer(3);
    await vi.waitFor(() => expect(t.view().session).toMatchObject({ ready: true }));
    expect(t.view().session!.steps[0]).toMatchObject({ did: 3, count: 3, state: 'now' });
    await t.next(false);
    expect(opened.map((s) => s.kind)).toEqual(['puzzles', 'lesson']);
    db.logEvent('lesson', { id: 9, title: 'The fork' });
    await t.next(false);
    expect([home, ended]).toEqual([1, 1]);
    const done = t.view().session!;
    expect(done).toMatchObject({ status: 'done', summary: ['3 answers, 3 right at the first try without help.', 'Finished: The fork.'] });
    expect(done.steps.map((s) => s.state)).toEqual(['done', 'done']);
    t.note('  Start with the fork puzzles. ');
    t.dismiss();
    expect(t.view().last).toMatchObject({ text: expect.stringMatching(/^A bit of everything, \d+ minutes?: 3 puzzles due again; Lesson: The fork\.$/), note: 'Start with the fork puzzles.' });
    // the day counts, and so does the week
    expect(t.view().days.at(-1)).toMatchObject({ worked: true });
    expect(t.view().streak).toMatchObject({ thisWeek: 1, target: 3 });
  });

  it('a step nobody touched is left out, whatever was pressed, and stopping early keeps what was done', async () => {
    await t.start('mix');
    await t.next(false);
    expect(t.view().session!.steps[0]!.state).toBe('skipped');
    t.stop();
    expect(t.view().session).toMatchObject({ status: 'done', summary: [expect.stringContaining('Nothing was finished')] });
    expect(db.recentEvents('session', 1).map((e) => JSON.parse(e.data).done)).toEqual([[]]);
  });

  it('goes on where it stood after a restart, and is over the next day', async () => {
    await t.start('mix');
    answer(2);
    await vi.waitFor(() => expect(t.view().session!.steps[0]!.did).toBe(2));
    t.dispose();
    t = make();
    expect(t.view().session).toMatchObject({ status: 'running', index: 0, steps: [{ did: 2 }, {}] });
    now = Date.now() + 86_400_000;
    expect(t.view().session).toBeUndefined();
    expect(t.view().last!.text).toMatch(/3 puzzles due again/);
    expect(t.view().plans.length).toBeGreaterThan(0);
  });

  it('a review skipped by its button is no review done', async () => {
    const review = { ...waiting, due: { puzzles: 0, openings: 0, endgames: 0 }, unreviewed: { id: 5, title: 'against rival', lost: true } };
    t = new TodayService({ ...(t as unknown as { o: ConstructorParameters<typeof TodayService>[0] }).o, waiting: () => review });
    expect(await t.start(t.plans()[0]!.id)).toBeNull();
    db.logEvent('own_review', { game: 5, skipped: true });
    await t.next(true);
    expect(t.view().session!.steps[0]).toMatchObject({ kind: 'review', state: 'skipped' });
    expect(t.view().days.at(-1)!.worked).toBe(false);
  });

  it('says so once after two losses in a row, offers no game, and is quiet when the owner has read it', () => {
    const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    games = [
      { id: 1, playedAt: ago(1.5), outcome: 'loss', daily: false },
      { id: 2, playedAt: ago(0.5), outcome: 'loss', daily: false },
    ];
    expect(t.view().tilt).toMatchObject({ losses: 2, game: 2, text: expect.stringMatching(/^2 losses in a row\. .*half an hour off, or look at one/) });
    expect(t.view().plans.flatMap((p) => p.steps.map((s) => s.kind))).not.toContain('play');
    t.tiltSeen();
    expect(t.view().tilt).toBeUndefined();
    games.push({ id: 3, playedAt: ago(0.1), outcome: 'loss', daily: false });
    expect(t.view().tilt).toMatchObject({ losses: 3 });
  });

  it('time in a game against a bot counts, though nothing is logged while it is played', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T18:00:00'));
    db.logEvent('bot_game_start', {});
    vi.setSystemTime(new Date('2026-12-22T18:24:00'));
    db.logEvent('bot_game', {});
    expect(t.view().days.at(-1)).toMatchObject({ day: '2026-12-22', minutes: 25, worked: true });
  });

  it('the log of settings leaves out what is not about training, and a change taken straight back', () => {
    db.logEvent('setting', { key: 'a', before: 1, after: 2 });
    db.logEvent('setting', { key: 'a', before: 2, after: 1 });
    db.logEvent('setting', { key: 'b', before: false, after: true });
    db.logEvent('setting', { key: 'accounts.lichess', before: '', after: 'someone' });
    expect(t.progress().experiments).toMatchObject([{ key: 'b', before: 'false', after: 'true', enough: false }]);
  });
});

describe('a preset', () => {
  it('changes exactly its keys, and is put back except for what the owner changed after it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cc-preset-'));
    const db = new Db(path.join(dir, 'app.sqlite'));
    try {
      const s = new Settings(db);
      const values = () => Object.fromEntries(s.all().map((x) => [x.key, x.value]));
      const start = values();
      expect(s.undoable()).toBeUndefined();
      const r = s.applyPreset('think_first');
      const preset = PRESETS.find((p) => p.id === 'think_first')!;
      const after = values();
      const changed = Object.keys(start).filter((k) => start[k] !== after[k]);
      expect(r).toMatchObject({ ok: true });
      expect(changed.sort()).toEqual(Object.keys(preset.values).filter((k) => preset.values[k] !== start[k]).sort());
      expect(s.undoable()).toBe(preset.name);
      // the same preset again changes nothing, and what it changed before can still be put back
      s.applyPreset('think_first');
      expect(s.undoable()).toBe(preset.name);
      s.set(changed[0]!, start[changed[0]!]);
      s.set('display.engineLines', true); // the preset wants it off; the owner turns it on afterwards
      expect(s.undoPreset()).toMatchObject({ ok: true, name: preset.name });
      expect(values()).toEqual({ ...start, 'display.engineLines': true });
      expect(s.undoable()).toBeUndefined();
      expect(s.undoPreset()).toMatchObject({ ok: false });
      // every change was logged
      expect(db.recentEvents('setting', 100).length).toBeGreaterThanOrEqual(2 * changed.length);
      expect(db.recentEvents('preset_undone', 5)).toHaveLength(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
