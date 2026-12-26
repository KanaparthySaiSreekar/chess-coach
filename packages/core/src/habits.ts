// Study habits (features G4, G8; PLAN WP 11.4). A day counts when real work was done on it: a handful of
// answers, a game gone through, a lesson finished; opening the app or one quick puzzle does not. The
// streak forgives: the default counts weeks that reached a small target, and the daily one lets days off
// go by. And after losses in a row the owner is told to stop for a while, once.

export type WorkKind = 'answer' | 'review' | 'lesson' | 'game' | 'line';
export type WorkItem = { at: string; kind: WorkKind };

/** answers (puzzles, cards, drills) that make a day count by themselves */
export const DAY_ANSWERS = 5;
/** time between two things done that still counts as studying */
const GAP_MINUTES = 5;

/** The local calendar day of a moment, as "2026-12-22". */
export function localDay(at: string | number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const dayNumber = (day: string) => Math.round(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000);
const dayOf = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
/** Monday of that day's week, as a day number (day 0 was a Thursday). */
const weekOf = (n: number) => n - ((n + 3) % 7);

/** The days on which real work was done. */
export function workDays(items: readonly WorkItem[]): Set<string> {
  const answers = new Map<string, number>();
  const out = new Set<string>();
  for (const it of items) {
    const day = localDay(it.at);
    if (it.kind !== 'answer') out.add(day);
    else {
      const n = (answers.get(day) ?? 0) + 1;
      answers.set(day, n);
      if (n >= DAY_ANSWERS) out.add(day);
    }
  }
  return out;
}

/** Minutes studied per day: the time between things done, where a longer pause is not counted. */
export function minutesByDay(times: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  const sorted = times.map((t) => Date.parse(t)).filter(Number.isFinite).sort((a, b) => a - b);
  for (const [i, t] of sorted.entries()) {
    const gap = i === 0 ? Infinity : (t - sorted[i - 1]!) / 60_000;
    const day = localDay(t);
    // the first thing after a pause took some time too: a minute is counted for it
    out.set(day, (out.get(day) ?? 0) + (gap <= GAP_MINUTES ? gap : 1));
  }
  for (const [d, m] of out) out.set(d, Math.round(m));
  return out;
}

export type StreakStyle = 'weekly' | 'daily' | 'off';
export type Streak = { style: 'weekly' | 'daily'; length: number; /** days worked this week, of the target */ thisWeek: number; target: number; text: string };

/** days off a week that the daily streak lets go by */
export const DAYS_OFF = 2;

/** The streak as of `today`. A week still going never breaks it, and neither does today. */
export function streakOf(days: ReadonlySet<string>, today: string, style: StreakStyle, target: number): Streak | null {
  if (style === 'off') return null;
  const now = dayNumber(today);
  const worked = new Set([...days].map(dayNumber));
  const inWeek = (monday: number) => [0, 1, 2, 3, 4, 5, 6].filter((i) => worked.has(monday + i)).length;
  const week = weekOf(now);
  const thisWeek = inWeek(week);
  const left = Math.max(0, target - thisWeek);
  const about = left === 0 ? 'This week is done.' : `${left} more ${left === 1 ? 'day' : 'days'} this week to reach ${target}.`;
  if (style === 'weekly') {
    let length = thisWeek >= target ? 1 : 0;
    for (let w = week - 7; inWeek(w) >= target; w -= 7) length++;
    return { style, length, thisWeek, target, text: `${length ? `${length} ${length === 1 ? 'week' : 'weeks'} in a row. ` : ''}${about}` };
  }
  let length = worked.has(now) ? 1 : 0;
  const off: number[] = [];
  for (let d = now - 1; ; d--) {
    if (worked.has(d)) {
      length++;
      continue;
    }
    off.push(d);
    // more days off within one stretch of seven than are let go: the streak began after them
    if (off.filter((x) => x - d < 7).length > DAYS_OFF || d < now - 3700) break;
  }
  return { style, length, thisWeek, target, text: `${length ? `${length} ${length === 1 ? 'day' : 'days'} of work, with up to ${DAYS_OFF} days off a week. ` : ''}${about}` };
}

/** The last `n` days, oldest first, for a small calendar. */
export function lastDays(today: string, n: number): string[] {
  const now = dayNumber(today);
  return Array.from({ length: n }, (_, i) => dayOf(now - (n - 1 - i)));
}

export type RecentGame = { id: number; playedAt: string; outcome?: 'win' | 'loss' | 'draw'; daily: boolean; /** bullet or blitz */ fast?: boolean };

/** The nudge toward slow games (K5): the newest ten games of the last month, when half of them or more were fast ones; null otherwise, and with fewer than four games. */
export function fastGames(games: readonly RecentGame[], now: number): { fast: number; of: number } | null {
  const list = games
    .filter((g) => now - Date.parse(g.playedAt) < 30 * 86_400_000)
    .sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt))
    .slice(0, 10);
  const fast = list.filter((g) => g.fast).length;
  return list.length >= 4 && fast * 2 >= list.length ? { fast, of: list.length } : null;
}
export type Tilt = { losses: number; /** the newest of them: the owner's "I know" is kept for it */ game: number; since: string };

/** games further apart than this are not one sitting */
export const SITTING_HOURS = 3;

/** Losses in a row in the sitting that is going on now (G8): null when there are fewer than `least`. Daily games go on for days and do not count. */
export function tiltOf(games: readonly RecentGame[], now: number, least: number): Tilt | null {
  const list = games.filter((g) => !g.daily).sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt));
  let at = now;
  let losses = 0;
  for (const g of list) {
    const t = Date.parse(g.playedAt);
    if (g.outcome !== 'loss' || at - t > SITTING_HOURS * 3_600_000) break;
    losses++;
    at = t;
  }
  return losses >= Math.max(1, least) ? { losses, game: list[0]!.id, since: list[0]!.playedAt } : null;
}
