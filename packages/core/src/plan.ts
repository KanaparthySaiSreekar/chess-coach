// The daily study plan (feature F3; PLAN WP 11.1): two or three ways to spend the time there is today,
// built by code from what is waiting: cards due again, a game not looked at yet, the habit that costs
// most, the weakest idea, the next lesson, and a game when the owner wants part of the time to be play.
// Every step says why it is there. Nothing here judges a move, and nothing is put in that is not there to do.

import type { SkippedStep } from './facts.ts';

export type PlanStepKind = 'puzzles' | 'openings' | 'endgames' | 'review' | 'lesson' | 'theme' | 'safety' | 'threat' | 'play';

export type PlanStep = {
  kind: PlanStepKind;
  title: string;
  /** one sentence: why this, today */
  why: string;
  minutes: number;
  /** how many answers finish it; none for a game, a review or a lesson, which end by themselves */
  count?: number;
  game?: number;
  lesson?: number;
  theme?: string;
  /** puzzles from the owner's games not tried yet, not the ones due again */
  fresh?: boolean;
};

export type PlanOption = { id: 'mix' | 'look_back' | 'learn' | 'play'; name: string; about: string; minutes: number; steps: PlanStep[]; suggested: boolean };

export type PlanInput = {
  /** the time there is today */
  minutes: number;
  /** how much of it is for playing, in percent */
  playShare: number;
  due: { puzzles: number; openings: number; endgames: number };
  /** puzzles from the owner's own games, not tried yet */
  newPuzzles: number;
  /** opening positions and endings never asked, as many as today's new ones allow */
  newOpenings: number;
  newEndgames: number;
  /** positions ready for the two drills that train a habit */
  drills: { safety: number; threat: number };
  /** the newest game of the owner's they have not gone through */
  unreviewed?: { id: number; title: string; lost: boolean };
  /** what goes wrong most often in their games */
  habit?: { step: SkippedStep; name: string };
  /** the idea their puzzle answers show as weakest */
  motif?: { theme: string; name: string };
  lesson?: { id: number; title: string; why: string };
  /** two or more losses in a row just now (G8): no game is offered */
  tilt: boolean;
};

export const PLAN_MINUTES = { least: 10, most: 120, puzzle: 1, opening: 0.5, newOpening: 1, endgame: 3, drill: 1, review: 12, lesson: 12, game: 25 } as const;

/** Which drill trains which skipped step; the others are trained by going through a game. */
const HABIT_DRILL: Partial<Record<SkippedStep, 'safety' | 'threat'>> = { missed_threat: 'threat', no_safety_check: 'safety', seemed_safe: 'safety', assumed_reply: 'threat' };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A step that fits in the time left, or null: `most` is the share of the plan it may take. */
type Maker = (left: number, most: number) => PlanStep | null;

function counted(have: number, each: number, least: number, make: (count: number, minutes: number) => PlanStep): Maker {
  return (left, most) => {
    const count = Math.min(have, Math.floor(Math.min(left, most) / each));
    if (count < Math.min(have, least) || count <= 0) return null;
    return make(count, Math.max(1, Math.ceil(count * each)));
  };
}
const fixed = (minutes: number, step: PlanStep | null): Maker => (left) => (step && left >= minutes ? step : null);

function makers(p: PlanInput) {
  const m = PLAN_MINUTES;
  const drill = p.habit ? HABIT_DRILL[p.habit.step] : undefined;
  return {
    puzzlesDue: counted(p.due.puzzles, m.puzzle, 3, (count, minutes) => ({ kind: 'puzzles', title: `${plural(count, 'puzzle')} due again`, why: 'They come back just before you would forget them, so they go first.', minutes, count })),
    openings: counted(p.due.openings, m.opening, 4, (count, minutes) => ({ kind: 'openings', title: `${plural(count, 'opening position')} due`, why: 'A few minutes keeps your openings in memory.', minutes, count })),
    endgames: counted(p.due.endgames, m.endgame, 1, (count, minutes) => ({ kind: 'endgames', title: `${plural(count, 'ending')} due again`, why: 'An ending you won once is worth winning again.', minutes, count })),
    review: fixed(
      m.review,
      p.unreviewed ? { kind: 'review', title: `Go through your game: ${p.unreviewed.title}`, why: p.unreviewed.lost ? 'A lost game shows best what to work on.' : 'You have not looked at this one yet.', minutes: m.review, game: p.unreviewed.id } : null,
    ),
    lesson: fixed(m.lesson, p.lesson ? { kind: 'lesson', title: `Lesson: ${p.lesson.title}`, why: p.lesson.why, minutes: m.lesson, lesson: p.lesson.id } : null),
    fresh: counted(p.newPuzzles, m.puzzle, 3, (count, minutes) => ({ kind: 'puzzles', title: `${plural(count, 'puzzle')} from your own games`, why: 'They are the moments you missed, waiting for a second try.', minutes, count, fresh: true })),
    newOpenings: counted(Math.min(8, p.newOpenings), m.newOpening, 3, (count, minutes) => ({ kind: 'openings', title: `${plural(count, 'new opening position')}`, why: 'A little of your repertoire at a time stays in memory best.', minutes, count, fresh: true })),
    newEndgames: counted(Math.min(1, p.newEndgames), m.endgame, 1, (count, minutes) => ({ kind: 'endgames', title: 'A new ending', why: 'Winning the simple endings is what turns a better game into a won one.', minutes, count, fresh: true })),
    theme: p.motif
      ? counted(8, m.puzzle, 5, (count, minutes) => ({ kind: 'theme', title: `${count} puzzles on one idea: ${p.motif!.name.toLowerCase()}`, why: 'Your answers show this idea is still shaky.', minutes, count, theme: p.motif!.theme }))
      : fixed(1, null),
    habit: drill
      ? counted(Math.min(8, p.drills[drill]), m.drill, 3, (count, minutes) => ({
          kind: drill,
          title: drill === 'safety' ? `Safety check: ${plural(count, 'move')}` : `What do they want? ${plural(count, 'position')}`,
          why: `What goes wrong most often in your games: ${p.habit!.name.charAt(0).toLowerCase()}${p.habit!.name.slice(1)}.`,
          minutes,
          count,
        }))
      : fixed(1, null),
    game: fixed(m.game, p.tilt ? null : { kind: 'play', title: 'A game, slowly', why: 'Use the thinking routine on every move: this is where the practice pays off.', minutes: m.game }),
  };
}

function build(o: Omit<PlanOption, 'steps' | 'minutes' | 'suggested'>, minutes: number, list: { make: Maker; share?: number }[]): PlanOption | null {
  const steps: PlanStep[] = [];
  let left = minutes;
  for (const { make, share } of list) {
    const step = make(left, share === undefined ? left : Math.max(5, minutes * share));
    // one step of a kind is enough; puzzles due again and new ones are two
    if (!step || (step.kind !== 'puzzles' && steps.some((x) => x.kind === step.kind))) continue;
    steps.push(step);
    left -= step.minutes;
  }
  return steps.length ? { ...o, steps, minutes: minutes - left, suggested: false } : null;
}

const shape = (o: PlanOption) => o.steps.map((s) => `${s.kind}:${s.game ?? s.lesson ?? s.theme ?? (s.fresh ? 'new' : '')}`).sort().join('|');

/** Two or three different plans for today, the suggested one first; fewer when there is little to do. */
export function dayPlans(input: PlanInput): PlanOption[] {
  const minutes = Math.round(Math.max(PLAN_MINUTES.least, Math.min(PLAN_MINUTES.most, input.minutes)));
  const s = makers(input);
  // part of the time is for a game when that part is long enough for a slow one
  const play = !input.tilt && (minutes * input.playShare) / 100 >= PLAN_MINUTES.game * 0.8 && minutes >= PLAN_MINUTES.game + 10;
  const study = play ? minutes - PLAN_MINUTES.game : minutes;
  const mix = build({ id: 'mix', name: 'A bit of everything', about: 'What is due first, then one thing to look into.' }, study, [
    { make: s.puzzlesDue, share: 0.35 },
    { make: s.openings, share: 0.25 },
    { make: s.endgames, share: 0.25 },
    { make: s.review },
    { make: s.lesson },
    { make: s.habit, share: 0.4 },
    { make: s.theme, share: 0.4 },
    { make: s.fresh, share: 0.5 },
  ]);
  if (mix && play) {
    const game = s.game(PLAN_MINUTES.game, PLAN_MINUTES.game);
    if (game) {
      mix.steps.push(game);
      mix.minutes += game.minutes;
    }
  }
  const back = build({ id: 'look_back', name: 'Look back', about: 'Your own games: what happened, and the same moments again.' }, minutes, [{ make: s.review }, { make: s.fresh, share: 0.5 }, { make: s.habit, share: 0.5 }, { make: s.puzzlesDue, share: 0.5 }]);
  const learn = build({ id: 'learn', name: 'Learn something new', about: 'One idea, shown and then practised.' }, minutes, [{ make: s.lesson }, { make: s.newEndgames, share: 0.2 }, { make: s.theme, share: 0.35 }, { make: s.newOpenings, share: 0.35 }, { make: s.openings, share: 0.4 }]);
  const game = input.tilt || minutes < PLAN_MINUTES.game + 5 ? null : build({ id: 'play', name: 'Play and look at it', about: 'A short warm-up, then a slow game.' }, minutes, [{ make: s.puzzlesDue, share: 0.2 }, { make: s.habit, share: 0.2 }, { make: s.game }, { make: s.review }]);
  // after a run of losses looking back comes first; else the mix
  const order = input.tilt ? [back, learn, mix] : [mix, back, learn, game];
  const out: PlanOption[] = [];
  for (const o of order) if (o && !out.some((x) => shape(x) === shape(o))) out.push(o);
  return out.slice(0, 3).map((o, i) => ({ ...o, suggested: i === 0 }));
}
