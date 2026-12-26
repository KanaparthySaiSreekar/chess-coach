import { describe, expect, it } from 'vitest';
import { fastGames, lastDays, localDay, minutesByDay, streakOf, tiltOf, workDays, type RecentGame, type WorkItem } from '../src/habits.ts';

// PLAN WP 11.4. Times are made in local time, as the owner lives them.
const at = (day: string, time = '18:00') => new Date(`${day}T${time}:00`).toISOString();
const answers = (day: string, n: number): WorkItem[] => Array.from({ length: n }, (_, i) => ({ at: at(day, `18:0${i}`), kind: 'answer' }));

describe('a day of work', () => {
  it('is a handful of answers, or one game gone through; one quick puzzle is not', () => {
    const days = workDays([...answers('2026-12-01', 5), ...answers('2026-12-02', 4), { at: at('2026-12-03'), kind: 'review' }]);
    expect([...days].sort()).toEqual(['2026-12-01', '2026-12-03']);
  });

  it('time studied leaves out the pauses', () => {
    const m = minutesByDay([at('2026-12-01', '18:00'), at('2026-12-01', '18:04'), at('2026-12-01', '18:08'), at('2026-12-01', '19:30'), at('2026-12-01', '19:32')]);
    expect(m.get('2026-12-01')).toBe(1 + 4 + 4 + 1 + 2);
  });

  it('a late evening belongs to the day it was', () => {
    expect(localDay(at('2026-12-01', '23:59'))).toBe('2026-12-01');
    expect(lastDays('2026-12-02', 3)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02']);
  });
});

describe('the streak', () => {
  // 2026-12-22 is a Tuesday: its week began on Monday the 21st
  const today = '2026-12-22';
  it('counts weeks that reached the target, and the week still going does not break it', () => {
    const days = new Set(['2026-12-08', '2026-12-10', '2026-12-12', '2026-12-14', '2026-12-16', '2026-12-20', '2026-12-21']);
    expect(streakOf(days, today, 'weekly', 3)).toMatchObject({ length: 2, thisWeek: 1, text: '2 weeks in a row. 2 more days this week to reach 3.' });
    // a week under the target ends it
    expect(streakOf(new Set([...days].filter((d) => d !== '2026-12-16')), today, 'weekly', 3)).toMatchObject({ length: 0 });
    expect(streakOf(new Set([...days, '2026-12-22']), today, 'weekly', 2)).toMatchObject({ length: 3, text: '3 weeks in a row. This week is done.' });
  });

  it('the daily one lets two days off a week go by, not three', () => {
    const run = (days: string[]) => streakOf(new Set(days), today, 'daily', 3)!.length;
    expect(run(['2026-12-21', '2026-12-20', '2026-12-18', '2026-12-16', '2026-12-15'])).toBe(5);
    expect(run(['2026-12-21', '2026-12-20', '2026-12-16'])).toBe(2);
    expect(run([])).toBe(0);
  });

  it('can be off', () => expect(streakOf(new Set(), today, 'off', 3)).toBeNull());
});

describe('losses in a row', () => {
  const now = Date.parse('2026-12-22T20:00:00Z');
  const game = (id: number, hoursAgo: number, outcome: RecentGame['outcome'], daily = false): RecentGame => ({ id, playedAt: new Date(now - hoursAgo * 3_600_000).toISOString(), outcome, daily });
  it('two in one sitting are noticed; a win, a long break or a Daily game are not counted in', () => {
    expect(tiltOf([game(1, 1.2, 'loss'), game(2, 0.4, 'loss'), game(3, 2, 'win')], now, 2)).toMatchObject({ losses: 2, game: 2 });
    expect(tiltOf([game(1, 1.2, 'loss'), game(2, 0.4, 'win')], now, 2)).toBeNull();
    expect(tiltOf([game(1, 9, 'loss'), game(2, 0.4, 'loss')], now, 2)).toBeNull();
    expect(tiltOf([game(1, 9, 'loss'), game(2, 8, 'loss')], now, 2)).toBeNull();
    expect(tiltOf([game(1, 1, 'loss'), game(2, 0.5, 'loss', true)], now, 2)).toBeNull();
    expect(tiltOf([game(1, 1, 'loss')], now, 1)).toMatchObject({ losses: 1 });
  });
});

describe('the nudge toward slow games (K5)', () => {
  const now = Date.parse('2026-12-20T18:00:00Z');
  const games = (fast: number, slow: number, daysAgo = 1): RecentGame[] => Array.from({ length: fast + slow }, (_, i) => ({ id: i, playedAt: new Date(now - daysAgo * 86_400_000 - i * 3_600_000).toISOString(), daily: false, fast: i < fast }));
  it('comes when half of the last ten games or more were fast, from four games on, this month only', () => {
    expect(fastGames(games(5, 5), now)).toEqual({ fast: 5, of: 10 });
    expect(fastGames(games(10, 30), now)).toEqual({ fast: 10, of: 10 });
    expect(fastGames(games(4, 6), now)).toBeNull();
    expect(fastGames(games(3, 0), now)).toBeNull();
    expect(fastGames(games(10, 0, 40), now)).toBeNull();
  });
});
