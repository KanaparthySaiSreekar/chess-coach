// The curriculum (feature F1; LEARNING §7; PLAN WP 9.6): the band map, the "move on when" rules of
// each band, and what to do next. A lesson or a band is suggested from evidence only: what the owner's
// analysed games and their answers show. What is not known yet is said to be not known, never guessed,
// and nothing is locked: the owner may open any lesson.

import type { SkippedStep } from './facts.ts';
import type { MotifStage } from './mastery.ts';
import type { SkillProfile } from './profile.ts';
import type { Lesson, LessonBand } from './lesson.ts';
import { STEP_NAME } from './tags.ts';

export const BAND_NAME: Record<LessonBand, string> = { '400–700': 'First: stop losing pieces', '700–1000': 'Then: win theirs' };

/** The thresholds are design rules of thumb (LEARNING §7: no source publishes cut-offs). */
export const MOVE_ON = {
  /** games before a measure says anything */
  games: 5,
  hungPerGame: 1,
  /** the published blunder rate near 1000 is 23.3 per 100 live moves (profile.ts) */
  blundersPer100: 25,
  openingLosses: 20,
  conversion: 70,
  /** basic mates given from a random start, in a row, without help */
  mates: 2,
};

export type Evidence = {
  profile: SkillProfile;
  /** the stage of a puzzle theme; undefined when it was never tried */
  motif: (theme: string) => MotifStage | undefined;
  /** the latest goes at the random starts of a mate, newest last: was the mate given without help? */
  mates: (kind: 'queen' | 'rook') => boolean[];
  done: ReadonlySet<string>;
};

export type MoveOnRule = { text: string; /** null: not known yet */ met: boolean | null; detail: string };

const known = (stage?: MotifStage) => (stage === undefined ? null : stage === 'full' || stage === 'mixed');
const STAGE: Record<MotifStage, string> = { example: 'not tried yet', partial: 'still being learnt', full: 'known', mixed: 'mastered' };

function motifRule(e: Evidence, theme: string, name: string): MoveOnRule {
  const stage = e.motif(theme);
  return { text: `${name} without hints`, met: known(stage), detail: stage ? STAGE[stage] : 'no puzzles on it yet' };
}
function mateRule(e: Evidence, kind: 'queen' | 'rook'): MoveOnRule {
  const goes = e.mates(kind);
  let row = 0;
  for (const ok of [...goes].reverse()) {
    if (!ok) break;
    row++;
  }
  return { text: `The ${kind} mate from any start`, met: goes.length ? row >= MOVE_ON.mates : null, detail: goes.length ? `${Math.min(row, MOVE_ON.mates)} of ${MOVE_ON.mates} in a row, without help` : 'not played from a new position yet' };
}
function measureRule(text: string, value: number | null, games: number, ok: (v: number) => boolean, say: (v: number) => string): MoveOnRule {
  if (value === null || games < MOVE_ON.games) return { text, met: null, detail: `needs ${MOVE_ON.games} analysed games (${games} so far)` };
  return { text, met: ok(value), detail: say(value) };
}

/** "Move on when", for one band: every rule with what the evidence says. */
export function moveOnRules(band: LessonBand, e: Evidence): MoveOnRule[] {
  const p = e.profile;
  if (band === '400–700') {
    // "clearly falling": the newer games better than the ones before, or already rare
    const h = p.hungPieces;
    const hung = h.recent ?? h.value;
    return [
      measureRule('Pieces hung less and less', hung, h.games, (v) => h.trend === 'better' || v <= MOVE_ON.hungPerGame, (v) => `${v} a game${h.trend === 'better' ? ', and falling' : ''}`),
      mateRule(e, 'queen'),
      mateRule(e, 'rook'),
      motifRule(e, 'mateIn1', 'Mate in one'),
      motifRule(e, 'fork', 'Forks'),
    ];
  }
  const b = p.blunders.recent ?? p.blunders.value;
  const o = p.openingLosses.recent ?? p.openingLosses.value;
  const c = p.conversion.recent ?? p.conversion.value;
  return [
    measureRule('Fewer blunders', b, p.blunders.games, (v) => v <= MOVE_ON.blundersPer100, (v) => `${v} in 100 moves; ${MOVE_ON.blundersPer100} or fewer to move on`),
    measureRule('Openings that are not lost', o, p.openingLosses.games, (v) => v <= MOVE_ON.openingLosses, (v) => `${v}% of games lost by move 12`),
    measureRule('Won games won', c, p.conversion.games, (v) => v >= MOVE_ON.conversion, (v) => `${v}% of won positions turned into wins`),
    motifRule(e, 'mateIn2', 'Mate in two'),
  ];
}

export type Suggestion = { lesson?: string; band?: LessonBand; text: string };

/** The band is behind the owner when every rule of it is met on the evidence. */
export const bandMet = (band: LessonBand, e: Evidence): boolean => moveOnRules(band, e).every((r) => r.met === true);

/**
 * What to do next. In the owner's band: the lesson for the step of the routine they skip most, when
 * their games show one; else the next lesson in order. The next band only when the profile shows this one's skills.
 */
export function suggest(lessons: readonly Lesson[], e: Evidence, bands: readonly LessonBand[] = ['400–700', '700–1000']): Suggestion | null {
  const open = (l: Lesson) => !e.done.has(l.id) && (l.needs ?? []).every((n) => e.done.has(n));
  for (const [i, band] of bands.entries()) {
    const met = bandMet(band, e);
    const next = bands[i + 1];
    // the skills are there: on to the next band, whether or not every lesson was opened
    if (met && next) continue;
    const here = lessons.filter((l) => l.band === band);
    const before = i > 0 ? `Your games and your answers show the skills of the ${bands[i - 1]} band: you are ready for this one. ` : '';
    const top: SkippedStep | undefined = e.profile.games >= 3 ? e.profile.steps[0]?.step : undefined;
    const forHabit = top ? here.find((l) => l.habit === top && open(l)) : undefined;
    if (forHabit) return { lesson: forHabit.id, band, text: `${before}What goes wrong most often in your games: ${STEP_NAME[top!].toLowerCase()}. "${forHabit.title}" trains that.` };
    const following = here.find(open);
    if (following) return { lesson: following.id, band, text: `${before}${e.done.size ? 'Next' : 'Start here'}: "${following.title}".` };
    if (!next) return { band, text: 'Every lesson is done. Keep them alive with puzzles, endgames and your own games.' };
    // every lesson done, the skills not all shown yet: say what is missing, and suggest nothing further
    const missing = moveOnRules(band, e).filter((r) => r.met !== true);
    return { band, text: `The lessons of this band are done. Before the next one: ${missing.map((r) => `${r.text.toLowerCase()} (${r.detail})`).join('; ')}.` };
  }
  return null;
}
