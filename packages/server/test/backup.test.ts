import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OngoingGame } from '@chess-coach/core';
import { applyRestore, BackupService, lookInto } from '../src/backup.ts';
import { Db, SCHEMA } from '../src/db.ts';

// PLAN WP 12.2: a backup restores onto a clean copy, and nothing the owner has is ever lost on the way.
const DAY = 86_400_000;

describe('backup and restore', () => {
  let dir: string;
  let dbFile: string;
  let db: Db;
  let every: 'daily' | 'weekly' | 'off';
  let now: number;
  const service = () => new BackupService({ db, dbFile, every: () => every, keep: () => 2, now: () => now });
  const answers = (n: number) => {
    for (let i = 0; i < n; i++) db.addAttempt({ contentId: i + 1, result: 'solved', hints: 0, misses: 0, ms: 1000, again: false });
  };
  const answered = (file: string) => {
    const x = new DatabaseSync(file, { readOnly: true });
    const n = Object.values(x.prepare('SELECT COUNT(*) FROM attempts').get()!)[0];
    x.close();
    return n;
  };
  const files = () => readdirSync(path.join(dir, 'backups')).sort();
  const live = { site: 'chesscom', siteId: 'daily-1' } as unknown as OngoingGame;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cc-backup-'));
    dbFile = path.join(dir, 'chess-coach.sqlite');
    db = new Db(dbFile);
    [every, now] = ['weekly', Date.now()];
  });
  afterEach(() => {
    try {
      db.close();
    } catch {
      /* closed by the test */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('a backup restores onto a clean copy: everything in it is back, what was there is kept, and that can be put back too', () => {
    answers(3);
    db.syncSet('x', { a: 1 });
    const made = service().make();
    expect(made.ok).toBe(true);
    const name = made.ok ? made.name : '';
    answers(4); // after the backup: seven answers now
    db.setOngoing('chesscom', [live]);

    const s = service();
    expect(s.open(name)).toEqual({ ok: true });
    expect(s.view().look).toMatchObject({ name, answers: 3, games: 0 });
    expect(s.restore(name)).toEqual({ ok: true });
    expect(s.view()).toMatchObject({ pending: name });
    // nothing has changed yet: it happens at the next start
    expect(answered(dbFile)).toBe(7);

    db.close();
    const done = applyRestore(dbFile)!;
    expect(done).toMatchObject({ ok: true });
    db = new Db(dbFile);
    expect(answered(dbFile)).toBe(3);
    expect(db.syncGet('x')?.value).toEqual({ a: 1 });
    // the games being played now are still known to the fair-play guard, though the backup is older than they are
    expect(db.ongoing()).toEqual([live]);
    expect(applyRestore(dbFile)).toBeNull();

    // and back again
    const before = files().find((f) => f.endsWith('-before-restore.sqlite'))!;
    expect(service().files().find((f) => f.name === before)!.kind).toBe('before');
    expect(service().restore(before)).toEqual({ ok: true });
    db.close();
    expect(applyRestore(dbFile)).toMatchObject({ ok: true });
    db = new Db(dbFile);
    expect(answered(dbFile)).toBe(7);
  });

  it('refuses what it cannot restore, and the data stays as it was', () => {
    answers(2);
    const good = service().make();
    const name = good.ok ? good.name : '';
    const folder = path.join(dir, 'backups');
    writeFileSync(path.join(folder, 'notes.sqlite'), 'not a database at all, only some words that are long enough to be read');
    const other = new DatabaseSync(path.join(folder, 'other.sqlite'));
    other.exec('CREATE TABLE t (a)');
    other.close();
    copyFileSync(path.join(folder, name), path.join(folder, 'newer.sqlite'));
    const newer = new DatabaseSync(path.join(folder, 'newer.sqlite'));
    newer.prepare('INSERT INTO migrations (id, applied_at) VALUES (?, ?)').run(SCHEMA + 1, 'x');
    newer.close();
    const s = service();
    expect(s.restore('notes.sqlite')).toEqual({ ok: false, reason: 'The file cannot be read as a Chess Coach backup.' });
    expect(s.restore('other.sqlite')).toEqual({ ok: false, reason: 'This is not a Chess Coach backup.' });
    expect(s.restore('newer.sqlite')).toEqual({ ok: false, reason: 'It was made by a newer version of Chess Coach than this one.' });
    // only a file of the folder, by its plain name
    expect(s.restore('../chess-coach.sqlite')).toMatchObject({ ok: false });
    expect(existsSync(path.join(dir, 'restore.json'))).toBe(false);

    // asked for, then called off
    s.restore(name);
    s.cancel();
    expect(applyRestore(dbFile)).toBeNull();

    // asked for, then the file broke before the start
    s.restore(name);
    db.close();
    writeFileSync(path.join(folder, name), 'broken');
    expect(applyRestore(dbFile)).toMatchObject({ ok: false, text: expect.stringMatching(/your data is as it was/) });
    db = new Db(dbFile);
    expect(answered(dbFile)).toBe(2);
    expect(applyRestore(dbFile)).toBeNull();
  });

  it('does not swap the file while another server has it open', () => {
    answers(2);
    const made = service().make();
    answers(1);
    service().restore(made.ok ? made.name : '');
    // `db` is still open here
    expect(applyRestore(dbFile)).toMatchObject({ ok: false, text: expect.stringMatching(/open in another Chess Coach/) });
    expect(answered(dbFile)).toBe(3);
    expect(existsSync(`${dbFile}.new`)).toBe(false);
  });

  it('makes one on its own when the newest is a week old, and clears away only its own', () => {
    const s = service();
    const mine = s.make();
    expect(s.auto()).toBeNull(); // one was made just now
    const age = (days: number) => {
      for (const f of files()) {
        const at = new Date(Date.parse(service().files().find((x) => x.name === f)!.at) - days * DAY);
        utimesSync(path.join(dir, 'backups', f), at, at);
      }
    };
    const made: string[] = [];
    for (let i = 0; i < 4; i++) {
      age(7);
      now += 1000;
      made.push(s.auto()!);
    }
    expect(made.every(Boolean)).toBe(true);
    // two of its own are kept (the setting), the newest; the owner's is still there
    expect(files()).toEqual([mine.ok ? mine.name : '', ...made.slice(2)].sort());
    age(7);
    every = 'off';
    expect(s.auto()).toBeNull();
    // looking into a backup leaves it as it was
    appendFileSync(path.join(dir, 'x'), '');
    expect(lookInto(path.join(dir, 'backups', made[3]!))).toMatchObject({ ok: true, look: { answers: 0 } });
  });
});
