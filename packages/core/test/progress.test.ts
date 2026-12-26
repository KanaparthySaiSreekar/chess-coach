import { describe, expect, it } from 'vitest';
import type { ProfileGame } from '../src/profile.ts';
import { experiments, measureSeries, measureWords, ratingRange } from '../src/progress.ts';

// PLAN WP 11.3, 11.5: fixture histories.
const day = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 86_400_000).toISOString();
const game = (n: number, blunders: number): ProfileGame => ({ id: n, playedAt: day(n), outcome: 'loss', you: 'white', winAfter: [50, 50], steps: [], numbers: { moves: 30, liveMoves: 20, liveBlunders: blunders, piecesLost: blunders } as ProfileGame['numbers'] });

describe('the measures over time', () => {
  it('are taken five games at a time, the newest games always in a full point', () => {
    const s = measureSeries([...Array(12)].map((_, i) => game(i, i < 7 ? 4 : 1)));
    // twelve games: the first two are left over, then 2–6 and 7–11
    expect(s.blunders.map((p) => p.value)).toEqual([20, 5]);
    expect(s.hungPieces.map((p) => p.value)).toEqual([4, 1]);
    expect(s.blunders[1]).toMatchObject({ games: 5, from: day(7), to: day(11) });
    expect(measureSeries([game(1, 1)]).blunders).toEqual([]);
  });
});

describe('where the rating may go', () => {
  const now = Date.parse(day(60));
  const points = (n: number, f: (i: number) => number, step = 2) => [...Array(n)].map((_, i) => ({ at: day(60 - (n - 1 - i) * step), rating: f(i) }));
  it('is a range, wider when the rating swings, and only half the trend is believed', () => {
    const steady = ratingRange(points(20, (i) => 500 + (i % 2) * 10), now)!;
    const wild = ratingRange(points(20, (i) => 500 + (i % 2) * 120), now)!;
    expect(steady.low).toBeLessThan(steady.now);
    expect(steady.high).toBeGreaterThan(steady.now);
    expect(wild.high - wild.low).toBeGreaterThan(2 * (steady.high - steady.low));
    // five points a day for forty days: 150 in a month if it all lasted
    const rising = ratingRange(points(20, (i) => 500 + i * 10), now)!;
    expect(rising.low).toBeGreaterThan(rising.now);
    expect((rising.low + rising.high) / 2 - rising.now).toBeLessThan(100);
  });
  it('says nothing with few games, a few days, or only old ones', () => {
    expect(ratingRange(points(10, () => 500), now)).toBeNull();
    expect(ratingRange(points(20, () => 500, 0.2), now)).toBeNull();
    expect(ratingRange(points(20, () => 500).map((p) => ({ ...p, at: new Date(Date.parse(p.at) - 200 * 86_400_000).toISOString() })), now)).toBeNull();
  });
});

describe('the log of settings', () => {
  it('puts a change beside the games before and after it, with its date, and says when there are too few', () => {
    const games = [...Array(12)].map((_, i) => game(i, i < 6 ? 4 : 2));
    const change = { at: new Date(Date.parse(day(6)) - 1000).toISOString(), key: 'coach.askFirst', label: 'Ask first', before: 'off', after: 'on' };
    const [late, first] = experiments([change, { ...change, at: day(11), key: 'x' }], games);
    expect(first).toMatchObject({ key: 'coach.askFirst', at: change.at, games: { before: 6, after: 6 }, enough: true });
    expect(first!.measures[0]).toEqual({ key: 'blunders', before: 20, after: 10 });
    expect(late).toMatchObject({ key: 'x', games: { after: 1 }, enough: false });
  });
});

describe('a measure in words', () => {
  it('has no decimals and no percent sign, so the coach may say it (rule R4)', () => {
    expect(measureWords('blunders', 6.4)).toBe('about 6 in every 100 moves');
    expect(measureWords('blunders', 10)).toBe('10 in every 100 moves');
    expect(measureWords('hungPieces', 0.8)).toBe('8 in every 10 games');
    expect(measureWords('hungPieces', 2)).toBe('2 a game');
    expect(measureWords('openingLosses', 33.3)).toBe('about 33 in every 100 games');
    expect(measureWords('conversion', 100)).toBe('100 in every 100 winning games');
  });
});
