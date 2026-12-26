import { describe, expect, it } from 'vitest';
import { bandMet, moveOnRules, suggest, type Evidence, type Lesson, type Measure, type MotifStage, type SkillProfile, type SkippedStep } from '../src/index.ts';

// PLAN WP 9.6: fixture profiles give the expected suggestion.
const measure = (value: number | null, games = 10, over: Partial<Measure> = {}): Measure => ({ value, recent: value, before: value, trend: null, games, ...over });
const profile = (over: Partial<SkillProfile> = {}): SkillProfile => ({ games: 10, blunders: measure(40), hungPieces: measure(2.4), openingLosses: measure(35), conversion: measure(50), steps: [], band: null, ...over });
const nothing: SkillProfile = { games: 0, blunders: measure(null, 0), hungPieces: measure(null, 0), openingLosses: measure(null, 0), conversion: measure(null, 0), steps: [], band: null };
const step = (s: SkippedStep) => ({ step: s, name: s, count: 9, perGame: 0.9, trend: null });
const evidence = (over: { profile?: SkillProfile; motifs?: Record<string, MotifStage>; queen?: boolean[]; rook?: boolean[]; done?: string[] } = {}): Evidence => ({
  profile: over.profile ?? nothing,
  motif: (t) => over.motifs?.[t],
  mates: (k) => (k === 'queen' ? over.queen : over.rook) ?? [],
  done: new Set(over.done ?? []),
});
const lesson = (id: string, band: Lesson['band'], over: Partial<Lesson> = {}): Lesson => ({ id, band, title: id.toUpperCase(), about: '', steps: [], ...over });
const lessons = [
  lesson('routine', '400–700', { habit: 'missed_threat' }),
  lesson('hanging', '400–700', { needs: ['routine'], habit: 'missed_free_material' }),
  lesson('safety', '400–700', { habit: 'no_safety_check' }),
  lesson('pin', '700–1000'),
];
const FIRST_BAND: Evidence = evidence({ profile: profile({ hungPieces: measure(0.6) }), motifs: { mateIn1: 'full', fork: 'mixed' }, queen: [false, true, true], rook: [true, true] });

describe('move on when', () => {
  it('says nothing about what is not known', () => {
    const rules = moveOnRules('400–700', evidence());
    expect(rules.map((r) => r.met)).toEqual([null, null, null, null, null]);
    expect(rules[0]!.detail).toBe('needs 5 analysed games (0 so far)');
    expect(moveOnRules('400–700', evidence({ profile: profile({ hungPieces: measure(0.2, 4) }) }))[0]!.met).toBeNull();
    expect(bandMet('400–700', evidence())).toBe(false);
  });

  it('pieces hung: rare, or clearly falling', () => {
    const hung = (m: Measure) => moveOnRules('400–700', evidence({ profile: profile({ hungPieces: m }) }))[0]!;
    expect(hung(measure(2.4)).met).toBe(false);
    expect(hung(measure(0.9)).met).toBe(true);
    expect(hung(measure(2.4, 10, { recent: 1.8, before: 3, trend: 'better' }))).toMatchObject({ met: true, detail: '1.8 a game, and falling' });
  });

  it('a mate counts when it was given twice in a row without help, the latest goes last', () => {
    const mate = (queen: boolean[]) => moveOnRules('400–700', evidence({ queen }))[1]!;
    expect(mate([true])).toMatchObject({ met: false, detail: '1 of 2 in a row, without help' });
    expect(mate([false, true, true]).met).toBe(true);
    expect(mate([true, true, false]).met).toBe(false);
  });

  it('a motif is known when it needs no hints any more', () => {
    const fork = (s?: MotifStage) => moveOnRules('400–700', evidence({ motifs: s ? { fork: s } : {} }))[4]!.met;
    expect([fork(), fork('example'), fork('partial'), fork('full'), fork('mixed')]).toEqual([null, false, false, true, true]);
  });
});

describe('what to do next', () => {
  it('a new owner starts at the first lesson, and goes on in order', () => {
    expect(suggest(lessons, evidence())).toEqual({ lesson: 'routine', band: '400–700', text: 'Start here: "ROUTINE".' });
    expect(suggest(lessons, evidence({ done: ['routine'] }))).toMatchObject({ lesson: 'hanging', text: 'Next: "HANGING".' });
  });

  it('the step skipped most in the owner\'s games comes first, when its lesson is open', () => {
    const s = suggest(lessons, evidence({ profile: profile({ steps: [step('no_safety_check'), step('missed_threat')] }) }));
    expect(s).toMatchObject({ lesson: 'safety', band: '400–700' });
    expect(s!.text).toContain('What goes wrong most often in your games');
    // the lesson for it needs another one first: the order of the path
    expect(suggest(lessons, evidence({ profile: profile({ steps: [step('missed_free_material')] }) }))).toMatchObject({ lesson: 'routine' });
    // two games show nothing yet
    expect(suggest(lessons, evidence({ profile: profile({ games: 2, steps: [step('no_safety_check')] }) }))).toMatchObject({ lesson: 'routine' });
  });

  it('offers the next band only when the profile shows this one\'s skills', () => {
    // every lesson done, the skills not shown: what is missing is said, and nothing further is suggested
    const done = suggest(lessons, evidence({ done: ['routine', 'hanging', 'safety'], profile: profile() }));
    expect(done!.lesson).toBeUndefined();
    expect(done!.band).toBe('400–700');
    expect(done!.text).toContain('pieces hung less and less (2.4 a game)');
    // the skills shown: on to the next band, though no lesson was opened
    expect(bandMet('400–700', FIRST_BAND)).toBe(true);
    const next = suggest(lessons, FIRST_BAND);
    expect(next).toMatchObject({ lesson: 'pin', band: '700–1000' });
    expect(next!.text).toContain('you are ready for this one');
  });

  it('says so when there is nothing left', () => {
    const all = { ...FIRST_BAND, done: new Set(lessons.map((l) => l.id)) };
    expect(suggest(lessons, all)).toMatchObject({ band: '700–1000', text: expect.stringContaining('Every lesson is done') });
  });
});
