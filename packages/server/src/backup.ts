// Backup and restore (PLAN WP 12.2). The owner's data is one database file; a backup is a clean copy of
// it in data/backups. Restoring replaces the file while the database is closed, which is at the server's
// next start: what is there then is copied first, so a restore can itself be taken back.
//
// Not in a backup: the downloaded datasets (they can be downloaded again) and the Lichess token (.env).

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BackupFile, BackupLook, BackupView } from '@chess-coach/core';
import { Db, SCHEMA } from './db.ts';

const FILE = /^[\w.-]+\.sqlite$/;
/** the copies made on their own, the only ones ever cleared away on their own */
const AUTO = /^chess-coach-\d{4}-\d\d-\d\d-\d{6}-auto\.sqlite$/;
const BEFORE = /-before-restore\.sqlite$/;
const DAY = 86_400_000;

const stamp = (t: number) => {
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

const paths = (dbFile: string) => {
  const data = path.dirname(dbFile);
  return { dir: path.join(data, 'backups'), order: path.join(data, 'restore.json') };
};

/** A name in the folder that no file has yet. */
function freeName(dir: string, t: number, end: string): string {
  let at = t;
  while (existsSync(path.join(dir, `chess-coach-${stamp(at)}${end}.sqlite`))) at += 1000;
  return `chess-coach-${stamp(at)}${end}.sqlite`;
}

/** What a file holds, or why it cannot be restored. Opened read-only: nothing in it changes. */
export function lookInto(file: string): { ok: true; look: Omit<BackupLook, 'name'> } | { ok: false; reason: string } {
  let sql: DatabaseSync | undefined;
  try {
    sql = new DatabaseSync(file, { readOnly: true });
    const one = (q: string) => Object.values(sql!.prepare(q).get() ?? {})[0] as number | string | null;
    if (one('PRAGMA quick_check') !== 'ok') return { ok: false, reason: 'The file is damaged.' };
    const tables = new Set((sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    if (!['migrations', 'settings', 'events', 'board_sessions'].every((t) => tables.has(t))) return { ok: false, reason: 'This is not a Chess Coach backup.' };
    if (Number(one('SELECT MAX(id) FROM migrations')) > SCHEMA) return { ok: false, reason: 'It was made by a newer version of Chess Coach than this one.' };
    return {
      ok: true,
      look: {
        games: tables.has('games') ? Number(one('SELECT COUNT(*) FROM games')) : 0,
        answers: tables.has('attempts') ? Number(one('SELECT COUNT(*) FROM attempts')) : 0,
        lastDay: (one('SELECT MAX(at) FROM events') as string | null) ?? undefined,
      },
    };
  } catch {
    return { ok: false, reason: 'The file cannot be read as a Chess Coach backup.' };
  } finally {
    sql?.close();
  }
}

/**
 * At the start, before the database is opened: the restore the owner asked for. The data there is copied
 * to the backups first. Whatever goes wrong, the data stays as it was; the text says what happened.
 */
export function applyRestore(dbFile: string, now = Date.now()): { ok: boolean; text: string } | null {
  const { dir, order } = paths(dbFile);
  if (!existsSync(order)) return null;
  const fresh = `${dbFile}.new`;
  try {
    const name = String((JSON.parse(readFileSync(order, 'utf8')) as { name?: unknown }).name);
    const file = path.join(dir, name);
    if (!FILE.test(name) || !existsSync(file)) throw new Error('that backup is not there any more');
    const seen = lookInto(file);
    if (!seen.ok) throw new Error(seen.reason);
    let kept = '';
    let ongoing: Record<string, string>[] = [];
    if (existsSync(dbFile)) {
      const old = new Db(dbFile);
      kept = freeName(dir, now, '-before-restore');
      old.copyTo(path.join(dir, kept));
      ongoing = old.ongoingRows();
      old.close();
      // the last one to close the file clears its log away: a log still there means someone else has it open
      if (existsSync(`${dbFile}-wal`)) throw new Error('the data is open in another Chess Coach. Close it and start again');
    }
    rmSync(fresh, { force: true });
    copyFileSync(file, fresh);
    // brought up to this version here, with the games that are being played now: the fair-play guard must know them from the first moment
    const next = new Db(fresh);
    next.addOngoingRows(ongoing);
    next.logEvent('restored', { from: name, kept });
    next.close();
    renameSync(fresh, dbFile);
    rmSync(order, { force: true });
    return { ok: true, text: `Restored from ${name}.${kept ? ` What was there before is kept as ${kept}.` : ''}` };
  } catch (e) {
    for (const f of [fresh, `${fresh}-wal`, `${fresh}-shm`]) rmSync(f, { force: true });
    rmSync(order, { force: true });
    return { ok: false, text: `The backup was not restored, your data is as it was: ${e instanceof Error ? e.message : String(e)}.` };
  }
}

export class BackupService {
  private o: { db: Db; dbFile: string; every: () => 'daily' | 'weekly' | 'off'; keep: () => number; now?: () => number; log?: (msg: string) => void };
  private dir: string;
  private order: string;
  private look?: BackupLook;
  /** what the restore at this start came to */
  restored: { ok: boolean; text: string } | null = null;
  private timer?: NodeJS.Timeout;

  constructor(o: BackupService['o']) {
    this.o = o;
    ({ dir: this.dir, order: this.order } = paths(o.dbFile));
  }

  private now() {
    return this.o.now?.() ?? Date.now();
  }

  /** The files in the folder, the newest first: also one the owner put there. */
  files(): BackupFile[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((name) => FILE.test(name))
      .map((name) => {
        const s = statSync(path.join(this.dir, name));
        return { name, at: s.mtime.toISOString(), bytes: s.size, kind: AUTO.test(name) ? ('auto' as const) : BEFORE.test(name) ? ('before' as const) : ('mine' as const) };
      })
      .sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name));
  }

  view(): BackupView {
    let pending: string | undefined;
    try {
      pending = existsSync(this.order) ? (JSON.parse(readFileSync(this.order, 'utf8')) as { name: string }).name : undefined;
    } catch {
      /* a broken order is thrown away at the next start */
    }
    return { dir: this.dir, files: this.files(), look: this.look, pending, restored: this.restored ?? undefined };
  }

  make(auto = false): { ok: true; name: string } | { ok: false; reason: string } {
    try {
      mkdirSync(this.dir, { recursive: true });
      const name = freeName(this.dir, this.now(), auto ? '-auto' : '');
      const file = path.join(this.dir, name);
      this.o.db.copyTo(file);
      const seen = lookInto(file);
      if (!seen.ok) {
        rmSync(file, { force: true });
        return { ok: false, reason: `The copy could not be read back: ${seen.reason}` };
      }
      return { ok: true, name };
    } catch (e) {
      return { ok: false, reason: `The backup could not be written: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** What is in one of them, before anything is decided. */
  open(name: string): { ok: true } | { ok: false; reason: string } {
    this.look = undefined;
    if (!this.files().some((f) => f.name === name)) return { ok: false, reason: 'That backup is not there any more.' };
    const seen = lookInto(path.join(this.dir, name));
    if (!seen.ok) return seen;
    this.look = { name, ...seen.look };
    return { ok: true };
  }

  /** Restore it at the next start (the file cannot be swapped under a running server). */
  restore(name: string): { ok: true } | { ok: false; reason: string } {
    const seen = this.open(name);
    if (!seen.ok) return seen;
    writeFileSync(this.order, JSON.stringify({ name }));
    this.look = undefined;
    return { ok: true };
  }

  /** Never mind: closes the look into a backup, and calls off a restore that has not happened yet. */
  cancel() {
    this.look = undefined;
    rmSync(this.order, { force: true });
  }

  /** The copy made on its own when the newest one is old enough; the oldest of its own are cleared away, the owner's never. */
  auto(): string | null {
    const every = this.o.every();
    if (every === 'off') return null;
    const newest = this.files()[0];
    // a day short of a week counts as a week: the server is not started at the same hour every time
    if (newest && this.now() - Date.parse(newest.at) < (every === 'daily' ? 0.9 : 6.5) * DAY) return null;
    const r = this.make(true);
    if (!r.ok) {
      this.o.log?.(r.reason);
      return null;
    }
    const own = this.files().filter((f) => f.kind === 'auto');
    for (const f of own.slice(Math.max(1, this.o.keep()))) rmSync(path.join(this.dir, f.name), { force: true });
    this.o.log?.(`backup: ${r.name}`);
    return r.name;
  }

  start() {
    this.auto();
    this.timer = setInterval(() => this.auto(), 6 * 3_600_000);
    this.timer.unref();
  }

  dispose() {
    clearInterval(this.timer);
  }
}
