// The Today tab (features F3, F8, G4, G8, G9, G10; PLAN Phase 11): the plans for the time there is, the
// guided session that leads through one of them, and what is improving. Everything is counted from what
// the owner did (the attempts and the event log); the steps themselves are played on their own tabs, each
// with its own coach. A session goes on from where it stood when the page or the server starts again.

import {
  dayPlans,
  experiments,
  lastDays,
  localDay,
  measureSeries,
  minutesByDay,
  ratingRange,
  streakOf,
  fastGames,
  tiltOf,
  workDays,
  type PlanInput,
  type PlanOption,
  type PlanStep,
  type ProfileGame,
  type RecentGame,
  type SettingChange,
  type StreakStyle,
  type TodayProgress,
  type TodaySession,
  type TodayView,
  type WorkItem,
  type WorkKind,
} from '@chess-coach/core';
import type { Db } from './db.ts';

/** The events that are the owner doing something: what "time studied" is counted from. */
const OWNER_EVENTS = ['move', 'puzzle', 'safety', 'threat', 'convert', 'endgame', 'opening_card', 'opening_line', 'lesson', 'vision', 'own_review', 'replay_start', 'replay_moment', 'replay_answer', 'replay_done', 'answer', 'ask', 'chip', 'bot_game_start', 'bot_game', 'open_game', 'speed_run', 'demo_try'];
/** … and the ones that are a piece of work by themselves, whatever else was done that day. */
const WORK_EVENTS: Record<string, WorkKind> = { vision: 'answer', own_review: 'review', replay_done: 'review', lesson: 'lesson', bot_game: 'game', opening_line: 'line' };
/** What counts towards a step: the types of the items answered. */
const STEP_TYPES: Partial<Record<PlanStep['kind'], string[]>> = { puzzles: ['puzzle_game', 'puzzle_db'], theme: ['puzzle_db', 'puzzle_game'], openings: ['opening'], endgames: ['endgame'], safety: ['safety'], threat: ['threat'] };

const SESSION_KEY = 'today_session';
const DAY = 86_400_000;

type StepState = 'todo' | 'now' | 'done' | 'skipped';
type Stored = { id: PlanOption['id']; name: string; startedAt: string; index: number; stepAt: string; steps: (PlanStep & { state: StepState; did: number })[]; endedAt?: string; note?: string };

export class TodayService {
  private readonly o: {
    db: Db;
    now?: () => number;
    minutes: () => number;
    playShare: () => number;
    streak: () => { style: StreakStyle; target: number };
    /** losses in a row that bring the reminder up; 0: never */
    tilt: () => number;
    /** whether to say that most games were fast ones (K5) */
    slowNudge: () => boolean;
    /** what is waiting: the parts of the plan's input that the app's own services know */
    waiting: () => Omit<PlanInput, 'minutes' | 'playShare' | 'tilt'>;
    games: () => RecentGame[];
    profileGames: () => ProfileGame[];
    ratings: () => { name: string; points: { at: string; rating: number }[] }[];
    settingName: (key: string, value: unknown) => { label: string; value: string } | null;
    /** put a step on its tab; a reason when it cannot be */
    open: (step: PlanStep) => Promise<string | null>;
    /** the session is over: back to the Today tab */
    home: () => void;
    onChange: () => void;
    onEnd?: () => void;
  };
  private session: Stored | null;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: TodayService['o']) {
    this.o = o;
    this.session = o.db.syncGet<Stored | null>(SESSION_KEY)?.value ?? null;
    this.newDay();
  }

  /** A session of another day is over, and today starts fresh. */
  private newDay() {
    const s = this.session;
    if (!s || localDay(s.startedAt) === localDay(this.now())) return;
    if (!s.endedAt) {
      const day = localDay(s.startedAt);
      const last = this.o.db.eventsSince(OWNER_EVENTS, s.startedAt).filter((e) => localDay(e.at) === day).at(-1)?.at ?? s.stepAt;
      const step = s.steps[s.index]!;
      step.state = step.did > 0 ? 'done' : 'skipped';
      this.end(last);
    }
    this.session = null;
    this.save();
  }

  private now() {
    return this.o.now?.() ?? Date.now();
  }
  private save() {
    this.o.db.syncSet(SESSION_KEY, this.session);
  }

  // ---------------------------------------------------------------- the session

  get running(): boolean {
    return !!this.session && !this.session.endedAt;
  }

  async start(id: string): Promise<string | null> {
    this.newDay();
    const plan = this.plans().find((p) => p.id === id);
    if (!plan) return 'That plan has changed: pick one again.';
    const at = new Date(this.now()).toISOString();
    this.session = { id: plan.id, name: plan.name, startedAt: at, stepAt: at, index: 0, steps: plan.steps.map((s, i) => ({ ...s, state: i === 0 ? 'now' : 'todo', did: 0 })) };
    this.o.db.logEvent('session_start', { plan: plan.id, minutes: plan.minutes, steps: plan.steps.map((s) => s.kind) });
    this.save();
    this.o.onChange();
    return this.o.open(this.session.steps[0]!);
  }

  /** The tab of the step under way, again. */
  async go(): Promise<string | null> {
    const s = this.session;
    return s && !s.endedAt ? this.o.open(s.steps[s.index]!) : null;
  }

  /** On to the next step: this one is done, or left out. */
  async next(skipped: boolean): Promise<string | null> {
    const s = this.session;
    if (!s || s.endedAt) return null;
    const step = s.steps[s.index]!;
    step.did = this.did(step, s.stepAt);
    // a counted step nobody answered was left out, whatever was pressed; a game or a review counts on the owner's word
    step.state = step.did === 0 && (skipped || step.count !== undefined) ? 'skipped' : 'done';
    s.index++;
    s.stepAt = new Date(this.now()).toISOString();
    if (s.index >= s.steps.length) {
      this.close();
      return null;
    }
    s.steps[s.index]!.state = 'now';
    this.save();
    this.o.onChange();
    return this.o.open(s.steps[s.index]!);
  }

  /** Enough for today: what was done stays done. */
  stop() {
    const s = this.session;
    if (!s || s.endedAt) return;
    const step = s.steps[s.index]!;
    step.did = this.did(step, s.stepAt);
    step.state = step.did > 0 ? 'done' : 'skipped';
    this.close();
  }

  private close() {
    this.end(new Date(this.now()).toISOString());
    this.o.home();
    this.o.onChange();
    this.o.onEnd?.();
  }

  private end(at: string) {
    const s = this.session!;
    for (const rest of s.steps.slice(s.index + 1)) rest.state = 'skipped';
    s.endedAt = at;
    s.index = s.steps.length;
    this.o.db.logEvent('session', { plan: s.id, name: s.name, startedAt: s.startedAt, endedAt: at, minutes: this.minutesOf(s), done: s.steps.filter((x) => x.state === 'done').map((x) => x.title), skipped: s.steps.filter((x) => x.state !== 'done').map((x) => x.title) });
    this.save();
  }

  /** The owner's note for next time. */
  note(text: string) {
    if (!this.session?.endedAt) return;
    this.session.note = text.trim().slice(0, 500);
    this.o.db.logEvent('session_note', { startedAt: this.session.startedAt, text: this.session.note });
    this.save();
    this.o.onChange();
  }

  /** Put the finished session away: the plans again. */
  dismiss() {
    if (!this.session?.endedAt) return;
    this.session = null;
    this.save();
    this.o.onChange();
  }

  private minutesOf(s: Stored): number {
    const end = s.endedAt ?? new Date(this.now()).toISOString();
    const times = [s.startedAt, ...studyTimes(this.o.db.eventsSince(OWNER_EVENTS, s.startedAt))].filter((t) => t <= end);
    return [...minutesByDay(times).values()].reduce((a, b) => a + b, 0);
  }

  /** How much of a step has been done since it began. */
  private did(step: PlanStep, since: string): number {
    const types = STEP_TYPES[step.kind];
    if (types) return this.o.db.attemptsSince(since).filter((a) => types.includes(a.type)).length;
    if (step.kind === 'review') return this.reviewed(since).filter((g) => g === step.game).length;
    if (step.kind === 'lesson') return this.o.db.eventsSince(['lesson'], since).filter((e) => (JSON.parse(e.data) as { id?: number }).id === step.lesson).length;
    // a game: against a bot here, or one played on a site since (it comes in with the next sync)
    return this.o.db.eventsSince(['bot_game'], since).length + this.o.games().filter((g) => g.playedAt >= since).length;
  }
  /** The games gone through since a moment: the owner's own review (not skipped), or the key moments with the coach. */
  private reviewed(since: string, until?: string): number[] {
    return this.o.db.eventsSince(['own_review', 'replay_done'], since).flatMap((e) => {
      const d = JSON.parse(e.data) as { game?: number; skipped?: boolean };
      return d.game === undefined || d.skipped || (until && e.at > until) ? [] : [d.game];
    });
  }

  private reached(step: PlanStep & { did: number }): boolean {
    return step.did >= (step.count ?? 1);
  }

  /** Something was done: the step's count moves (looked at a moment later, many events come at once). */
  touched(type: string) {
    if (!this.running || !OWNER_EVENTS.includes(type) || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const s = this.session;
      if (!s || s.endedAt) return;
      const step = s.steps[s.index]!;
      const did = this.did(step, s.stepAt);
      if (did === step.did) return;
      step.did = did;
      this.save();
      this.o.onChange();
    }, 250);
    this.timer.unref?.();
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
  }

  // ---------------------------------------------------------------- the plans, the habits

  private tilt() {
    const least = this.o.tilt();
    if (!least) return null;
    const t = tiltOf(this.o.games(), this.now(), least);
    if (!t) return null;
    const seen = this.o.db.recentEvents('tilt_seen', 1)[0];
    return seen && (JSON.parse(seen.data) as { game: number }).game === t.game ? null : t;
  }

  /** The owner has read the reminder: it does not come back for these losses. */
  tiltSeen() {
    const t = this.tilt();
    if (!t) return;
    this.o.db.logEvent('tilt_seen', { game: t.game, losses: t.losses });
    this.o.onChange();
  }

  plans(): PlanOption[] {
    return dayPlans({ ...this.o.waiting(), minutes: this.o.minutes(), playShare: this.o.playShare(), tilt: !!this.tilt() });
  }

  view(): TodayView {
    this.newDay();
    const db = this.o.db;
    const today = localDay(this.now());
    const since = new Date(this.now() - 400 * DAY).toISOString();
    const events = db.eventsSince(OWNER_EVENTS, since);
    const items: WorkItem[] = [...db.attemptsSince(since).map((a): WorkItem => ({ at: a.at, kind: 'answer' })), ...events.flatMap((e): WorkItem[] => (WORK_EVENTS[e.type] && !(e.type === 'own_review' && (JSON.parse(e.data) as { skipped?: boolean }).skipped) ? [{ at: e.at, kind: WORK_EVENTS[e.type]! }] : []))];
    const days = workDays(items);
    const minutes = minutesByDay(studyTimes(events));
    const { style, target } = this.o.streak();
    const tilt = this.tilt();
    const fast = this.o.slowNudge() ? fastGames(this.o.games(), this.now()) : null;
    return {
      minutes: this.o.minutes(),
      plans: this.running ? [] : this.plans(),
      session: this.sessionView(),
      last: this.last(),
      tilt: tilt ? { losses: tilt.losses, game: tilt.game, text: `${tilt.losses} losses in a row. Most players play worse right after losing: take half an hour off, or look at one of the games instead of starting another.` } : undefined,
      slow: fast ? `${fast.fast} of your last ${fast.of} games were blitz or faster. Slow games teach more: there is time for the thinking routine on every move.` : undefined,
      streak: streakOf(days, today, style, target) ?? undefined,
      days: lastDays(today, 28).map((d) => ({ day: d, worked: days.has(d), minutes: minutes.get(d) ?? 0 })),
    };
  }

  private sessionView(): TodaySession | undefined {
    const s = this.session;
    if (!s) return undefined;
    const step = s.steps[s.index];
    return {
      status: s.endedAt ? 'done' : 'running',
      name: s.name,
      steps: s.steps.map(({ kind, title, why, minutes, count, state, did }) => ({ kind, title, why, minutes, count, state, did })),
      index: s.index,
      ready: !!step && !s.endedAt && this.reached(step),
      minutes: this.minutesOf(s),
      note: s.note,
      summary: s.endedAt ? this.summary(s) : undefined,
    };
  }

  /** What the session came to, counted. */
  private summary(s: Stored): string[] {
    const end = s.endedAt!;
    const answers = this.o.db.attemptsSince(s.startedAt).filter((a) => a.at <= end && a.type !== 'lesson' && a.type !== 'model_game');
    const clean = answers.filter((a) => a.result === 'solved' && a.hints === 0 && a.misses === 0).length;
    const out: string[] = [];
    if (answers.length) out.push(`${answers.length} ${answers.length === 1 ? 'answer' : 'answers'}, ${clean} right at the first try without help.`);
    const games = new Set(this.reviewed(s.startedAt, end));
    if (games.size) out.push(`${games.size === 1 ? 'One game' : `${games.size} games`} of yours gone through.`);
    for (const e of this.o.db.eventsSince(['lesson'], s.startedAt).filter((x) => x.at <= end)) out.push(`Finished: ${(JSON.parse(e.data) as { title?: string }).title ?? 'a lesson'}.`);
    for (const t of this.o.db.takeawaysSince(s.startedAt).slice(0, 2)) out.push(`To take along: ${t.text}`);
    return out.length ? out : ['Nothing was finished this time. That is fine: the plan is here again tomorrow.'];
  }

  private last(): TodayView['last'] {
    // the session before the one on the page
    const row = this.o.db.recentEvents('session', 2).map((e) => ({ at: e.at, d: JSON.parse(e.data) as { startedAt: string; endedAt: string; name: string; minutes: number; done: string[] } })).find((x) => x.d.startedAt !== this.session?.startedAt);
    if (!row) return undefined;
    const note = this.o.db.recentEvents('session_note', 5).map((e) => JSON.parse(e.data) as { startedAt: string; text: string }).find((n) => n.startedAt === row.d.startedAt)?.text;
    return { at: row.d.endedAt, text: `${row.d.name}, ${row.d.minutes} ${row.d.minutes === 1 ? 'minute' : 'minutes'}${row.d.done.length ? `: ${row.d.done.join('; ')}` : ''}.`, note: note || undefined };
  }

  // ---------------------------------------------------------------- progress

  progress(): TodayProgress {
    const games = this.o.profileGames();
    const changes: SettingChange[] = [];
    for (const e of this.o.db.recentEvents('setting', 200)) {
      const d = JSON.parse(e.data) as { key: string; before: unknown; after: unknown };
      const [was, is] = [this.o.settingName(d.key, d.before), this.o.settingName(d.key, d.after)];
      if (was && is) changes.push({ at: e.at, key: d.key, label: is.label, before: was.value, after: is.value });
    }
    return {
      games: games.length,
      series: measureSeries(games),
      ratings: this.o.ratings().map((r) => ({ name: r.name, now: r.points[r.points.length - 1]!.rating, games: r.points.length, range: ratingRange(r.points, this.now()) ?? undefined })),
      experiments: experiments(settled(changes), games).slice(0, 12),
    };
  }
}

/** The moments the owner was at work. A game against a bot leaves a mark only when it starts and ends: the time between is filled in. */
function studyTimes(events: { at: string; type: string }[]): string[] {
  const out: string[] = [];
  let game: number | null = null;
  for (const e of events) {
    const t = Date.parse(e.at);
    if (e.type === 'bot_game_start') game = t;
    else if (e.type === 'bot_game' && game !== null) {
      if (t - game < 2 * 3_600_000) for (let x = game + 240_000; x < t; x += 240_000) out.push(new Date(x).toISOString());
      game = null;
    }
    out.push(e.at);
  }
  return out;
}

/** A setting tried back and forth within the hour is one change, and none when it ends where it began. `changes`: newest first. */
function settled(changes: SettingChange[]): SettingChange[] {
  const out: SettingChange[] = [];
  for (const c of [...changes].reverse()) {
    const prev = out.findLast((x) => x.key === c.key);
    if (prev && Date.parse(c.at) - Date.parse(prev.at) < 3_600_000) {
      prev.after = c.after;
      prev.at = c.at;
    } else out.push({ ...c });
  }
  return out.filter((c) => c.before !== c.after);
}
