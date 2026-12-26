import { describe, expect, it } from 'vitest';
import { dayPlans, type PlanInput } from '../src/plan.ts';

// PLAN WP 11.1: fixture states give sensible, different options.
const rich: PlanInput = {
  minutes: 30,
  playShare: 0,
  due: { puzzles: 12, openings: 20, endgames: 2 },
  newPuzzles: 9,
  newOpenings: 5,
  newEndgames: 4,
  drills: { safety: 10, threat: 10 },
  unreviewed: { id: 7, title: 'against rival, lost', lost: true },
  habit: { step: 'no_safety_check', name: 'No safety check on your own move' },
  motif: { theme: 'fork', name: 'Fork' },
  lesson: { id: 3, title: 'The fork', why: 'Next in your path.' },
  tilt: false,
};
const kinds = (o: { steps: { kind: string }[] }) => o.steps.map((s) => s.kind);

describe('the plan for today', () => {
  it('offers three different ways to spend the time, the mix first, none longer than the time there is', () => {
    const plans = dayPlans(rich);
    expect(plans.map((p) => p.id)).toEqual(['mix', 'look_back', 'learn']);
    expect(plans.map((p) => p.suggested)).toEqual([true, false, false]);
    for (const p of plans) {
      expect(p.minutes, p.id).toBeLessThanOrEqual(30);
      expect(p.minutes, p.id).toBe(p.steps.reduce((n, s) => n + s.minutes, 0));
      for (const s of p.steps) expect(s.why.length, s.title).toBeGreaterThan(10);
    }
    // what is due comes first in the mix, and takes only part of it
    expect(kinds(plans[0]!).slice(0, 3)).toEqual(['puzzles', 'openings', 'endgames']);
    expect(plans[0]!.steps[0]).toMatchObject({ count: 10, minutes: 10 });
    expect(kinds(plans[1]!)[0]).toBe('review');
    expect(kinds(plans[2]!)).toEqual(['lesson', 'endgames', 'theme', 'openings']);
    expect(plans[2]!.steps[1]).toMatchObject({ title: 'A new ending', count: 1, fresh: true });
  });

  it('the habit that costs most picks the drill, and says so', () => {
    const step = (habit: PlanInput['habit']) => dayPlans({ ...rich, habit })[1]!.steps.find((s) => s.kind === 'safety' || s.kind === 'threat');
    expect(step(rich.habit)).toMatchObject({ kind: 'safety', why: 'What goes wrong most often in your games: no safety check on your own move.' });
    expect(step({ step: 'missed_threat', name: 'Their threat went unanswered' })?.kind).toBe('threat');
    expect(step({ step: 'time', name: 'Played too fast' })).toBeUndefined();
  });

  it('keeps part of a long session for a slow game when part of the time is for playing', () => {
    const plans = dayPlans({ ...rich, minutes: 60, playShare: 40 });
    expect(kinds(plans[0]!).at(-1)).toBe('play');
    expect(plans[0]!.minutes).toBeLessThanOrEqual(60);
    // a short session has no room for one
    expect(dayPlans({ ...rich, minutes: 20, playShare: 40 }).flatMap(kinds)).not.toContain('play');
  });

  it('after losses in a row looking back is suggested, and no game is offered', () => {
    const plans = dayPlans({ ...rich, minutes: 60, playShare: 60, tilt: true });
    expect(plans[0]).toMatchObject({ id: 'look_back', suggested: true });
    expect(plans.flatMap(kinds)).not.toContain('play');
  });

  it('a new owner gets the lesson, and nothing that is not there; with nothing at all there is no plan', () => {
    const empty: PlanInput = { minutes: 20, playShare: 0, due: { puzzles: 0, openings: 0, endgames: 0 }, newPuzzles: 0, newOpenings: 0, newEndgames: 0, drills: { safety: 0, threat: 0 }, tilt: false };
    const plans = dayPlans({ ...empty, lesson: rich.lesson });
    // the mix and "learn" would be the same plan: it is offered once
    expect(plans).toHaveLength(1);
    expect(kinds(plans[0]!)).toEqual(['lesson']);
    expect(dayPlans(empty)).toEqual([]);
    // one card due is still worth doing
    expect(dayPlans({ ...empty, due: { puzzles: 1, openings: 0, endgames: 0 } })[0]!.steps[0]).toMatchObject({ title: '1 puzzle due again', count: 1 });
  });
});
