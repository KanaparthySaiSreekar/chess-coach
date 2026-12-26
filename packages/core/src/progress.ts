// What is improving (features G9, G10; PLAN WP 11.3, 11.5). The things the owner can work on come first:
// the four measures of the profile over time, five games at a time. The rating comes second, and where it
// may be in a month is given as a range, never as one number. The log of settings puts each change beside
// the games before it and after it, and says when there are too few of them to mean anything.

import { buildProfile, type ProfileGame } from './profile.ts';

export type MeasureKey = 'blunders' | 'hungPieces' | 'openingLosses' | 'conversion';
export const MEASURES: { key: MeasureKey; label: string; unit: string; lowerIsBetter: boolean }[] = [
  { key: 'blunders', label: 'Blunders in 100 moves', unit: '', lowerIsBetter: true },
  { key: 'hungPieces', label: 'Pieces hung a game', unit: '', lowerIsBetter: true },
  { key: 'openingLosses', label: 'Games lost in the opening', unit: '%', lowerIsBetter: true },
  { key: 'conversion', label: 'Winning games you won', unit: '%', lowerIsBetter: false },
];

/** A measure's value as the coach may say it: whole numbers in words, no percent sign and no decimals (rule R4). */
export function measureWords(key: MeasureKey, value: number): string {
  if (key === 'hungPieces') return Number.isInteger(value) ? `${value} a game` : `${Math.round(value * 10)} in every 10 games`;
  const n = Math.round(value);
  return `${n === value ? '' : 'about '}${n} in every 100 ${key === 'blunders' ? 'moves' : key === 'openingLosses' ? 'games' : 'winning games'}`;
}

/** games in one point of a line */
export const POINT_GAMES = 5;

export type SeriesPoint = { from: string; to: string; games: number; value: number | null };

/** Each measure over the analysed games, oldest first, POINT_GAMES at a time; the newest point is always full. */
export function measureSeries(all: readonly ProfileGame[], points = 12): Record<MeasureKey, SeriesPoint[]> {
  const games = [...all].sort((a, b) => a.playedAt.localeCompare(b.playedAt) || a.id - b.id);
  const out: Record<MeasureKey, SeriesPoint[]> = { blunders: [], hungPieces: [], openingLosses: [], conversion: [] };
  const first = Math.max(games.length % POINT_GAMES, games.length - points * POINT_GAMES);
  for (let i = first; i + POINT_GAMES <= games.length; i += POINT_GAMES) {
    const part = games.slice(i, i + POINT_GAMES);
    const p = buildProfile(part);
    for (const m of MEASURES) out[m.key].push({ from: part[0]!.playedAt, to: part[part.length - 1]!.playedAt, games: p[m.key].games, value: p[m.key].value });
  }
  return out;
}

export type RatingPoint = { at: string; rating: number };
export type RatingRange = { now: number; low: number; high: number; days: number; games: number };

/** what a forecast needs before it says anything */
export const FORECAST = { games: 15, days: 14, ahead: 30 } as const;

/**
 * Where a rating may be in a month if things go on as they are: the straight line through the last three
 * months of games, with a spread from how much the rating swings around it (about 8 times in 10 inside).
 * The trend is only half trusted, since few of them last. Null with too few games or days.
 */
export function ratingRange(points: readonly RatingPoint[], now: number): RatingRange | null {
  const day = 86_400_000;
  const list = points.map((p) => ({ x: (Date.parse(p.at) - now) / day, y: p.rating })).filter((p) => Number.isFinite(p.x) && p.x <= 0.5 && p.x >= -90).sort((a, b) => a.x - b.x);
  if (list.length < FORECAST.games || list[list.length - 1]!.x - list[0]!.x < FORECAST.days) return null;
  const n = list.length;
  const mx = list.reduce((s, p) => s + p.x, 0) / n;
  const my = list.reduce((s, p) => s + p.y, 0) / n;
  const sxx = list.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const slope = sxx ? list.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx : 0;
  const sd = Math.sqrt(list.reduce((s, p) => s + (p.y - (my + slope * (p.x - mx))) ** 2, 0) / Math.max(1, n - 2));
  const latest = list[n - 1]!.y;
  const middle = latest + slope * FORECAST.ahead * 0.5;
  // the swing of single games, and how unsure the slope itself is a month out
  const spread = 1.28 * Math.sqrt(sd ** 2 + (sxx ? (sd ** 2 / sxx) * FORECAST.ahead ** 2 : 0) + (slope * FORECAST.ahead * 0.5) ** 2 / 4);
  const ten = (v: number) => Math.round(v / 10) * 10;
  return { now: latest, low: ten(middle - Math.max(20, spread)), high: ten(middle + Math.max(20, spread)), days: FORECAST.ahead, games: n };
}

export type SettingChange = { at: string; key: string; label: string; before: string; after: string };
export type Experiment = SettingChange & { games: { before: number; after: number }; measures: { key: MeasureKey; before: number | null; after: number | null }[]; /** false: too few games on one side to say anything */ enough: boolean };

/** games on each side of a change that are looked at, and how many make it worth reading */
export const EXPERIMENT = { window: 10, enough: 5 } as const;

/** Each change of a setting beside the games just before and just after it, the newest change first. */
export function experiments(changes: readonly SettingChange[], games: readonly ProfileGame[]): Experiment[] {
  const sorted = [...games].sort((a, b) => a.playedAt.localeCompare(b.playedAt));
  return [...changes]
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((c) => {
      const before = sorted.filter((g) => g.playedAt < c.at).slice(-EXPERIMENT.window);
      const after = sorted.filter((g) => g.playedAt >= c.at).slice(0, EXPERIMENT.window);
      const [b, a] = [buildProfile(before), buildProfile(after)];
      return {
        ...c,
        games: { before: before.length, after: after.length },
        enough: before.length >= EXPERIMENT.enough && after.length >= EXPERIMENT.enough,
        measures: MEASURES.map((m) => ({ key: m.key, before: b[m.key].value, after: a[m.key].value })),
      };
    });
}
