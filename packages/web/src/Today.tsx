// The Today tab (features F3, F8, G4, G8, G9, G10; PLAN Phase 11): what to do with the time there is, the
// session that leads through it, and what is getting better. The plans, the counts and every sentence
// come from the server, worked out from what the owner did; the charts plot those numbers and nothing else.

import { ArrowRight, Check, Minus, Play, X } from 'lucide-react';
import { useState } from 'react';
import { MEASURES, type Experiment, type MeasureKey, type PlanOption, type SeriesPoint, type TodayProgress, type TodaySession, type TodayView } from '@chess-coach/core';
import { BoardCoach } from './OpeningCoach.tsx';
import { send, setting, type Store } from './store.ts';
import { Segmented } from './ui.tsx';

const minutes = (n: number) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;
const dayName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const date = (at: string) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const TIMES = [15, 30, 45, 60, 90];

function Plan({ p }: { p: PlanOption }) {
  return (
    <li className={`plan${p.suggested ? ' suggested' : ''}`}>
      <header>
        <h3>{p.name}</h3>
        <span className="muted">{minutes(p.minutes)}</span>
      </header>
      <p className="muted">{p.about}</p>
      <ol className="plan-steps">
        {p.steps.map((st) => (
          <li key={st.title}>
            <span>{st.title}</span>
            <span className="muted">{st.why}</span>
          </li>
        ))}
      </ol>
      <button className={`btn${p.suggested ? ' primary' : ''}`} onClick={() => send({ type: 'today', action: 'start', plan: p.id })}>
        <Play size={14} strokeWidth={2.2} aria-hidden="true" />
        {p.suggested ? "Start today's session" : 'Start this one'}
      </button>
    </li>
  );
}

const progressOf = (st: TodaySession['steps'][number]) => (st.count ? `${Math.min(st.did, st.count)} of ${st.count}` : st.did ? 'done' : `about ${minutes(st.minutes)}`);

/** The buttons of the session under way: beside its steps, and in the bar on every other tab. */
function SessionButtons({ v, here }: { v: TodaySession; here: boolean }) {
  const last = v.index === v.steps.length - 1;
  return (
    <span className="session-buttons">
      {here && (
        <button className={`btn small${v.ready ? '' : ' primary'}`} onClick={() => send({ type: 'today', action: 'go' })}>
          Go to this step
        </button>
      )}
      <button className={`btn small${v.ready ? ' primary' : ''}`} onClick={() => send({ type: 'today', action: 'next' })}>
        {last ? <Check size={14} strokeWidth={2.2} aria-hidden="true" /> : <ArrowRight size={14} strokeWidth={2.2} aria-hidden="true" />}
        {last ? 'Finish' : 'Next step'}
      </button>
      {!v.ready && (
        <button className="link" onClick={() => send({ type: 'today', action: 'skip' })}>
          Leave this out
        </button>
      )}
      {!last && (
        <button className="link" onClick={() => send({ type: 'today', action: 'stop' })}>
          Enough for today
        </button>
      )}
    </span>
  );
}

/** The session under way, on the tab its step is played on (F8). */
export function SessionBar({ s }: { s: Store }) {
  const v = s.today?.session;
  if (!v || v.status !== 'running' || s.mode === 'today') return null;
  const st = v.steps[v.index];
  if (!st) return null;
  return (
    <div className="session-bar" role="region" aria-label="Today's session">
      <span className="session-step">
        Step {v.index + 1} of {v.steps.length}
      </span>
      <span className="session-title">
        <b>{st.title}</b> <span className="muted">{st.why}</span>
      </span>
      <span className="session-count" role="status">
        {progressOf(st)}
      </span>
      <SessionButtons v={v} here={false} />
    </div>
  );
}

function Session({ v }: { v: TodaySession }) {
  const [note, setNote] = useState(v.note ?? '');
  const over = v.status === 'done';
  return (
    <section className="today-session" aria-label="Today's session">
      <header>
        <h3>{over ? 'Done for today' : v.name}</h3>
        <span className="muted">
          {minutes(v.minutes)}
          {over ? '' : ' so far'}
        </span>
      </header>
      <ol className="session-steps">
        {v.steps.map((st, i) => (
          <li key={i} className={st.state} aria-current={st.state === 'now' ? 'step' : undefined}>
            <i aria-hidden="true">{st.state === 'done' ? <Check size={13} strokeWidth={2.6} /> : st.state === 'skipped' ? <Minus size={13} strokeWidth={2.6} /> : i + 1}</i>
            <span>
              <b>{st.title}</b>
              {st.state === 'now' && <span className="muted"> {st.why}</span>}
            </span>
            <span className="muted">{st.state === 'skipped' ? 'left out' : st.state === 'done' ? (st.count ? `${st.did} done` : 'done') : progressOf(st)}</span>
          </li>
        ))}
      </ol>
      {!over && <SessionButtons v={v} here />}
      {over && (
        <>
          <ul className="session-summary">
            {(v.summary ?? []).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <label className="session-note">
            <span className="field-label">A note for next time</span>
            <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note.trim() !== (v.note ?? '') && send({ type: 'today', action: 'note', text: note })} placeholder="What do you want to remember, or do first next time?" />
          </label>
          <button className="btn" onClick={() => send({ type: 'today', action: 'dismiss' })}>
            Show me the plans again
          </button>
        </>
      )}
    </section>
  );
}

/** Four weeks of days, the worked ones filled; a row a week, so the same weekdays stand under each other. */
function Days({ v }: { v: TodayView }) {
  const week = v.days.slice(-7).reduce((n, d) => n + d.minutes, 0);
  const worked = v.days.filter((d) => d.worked).length;
  return (
    <section className="today-days" aria-label="The days you worked">
      <h3>Your weeks</h3>
      <div className="day-grid" role="img" aria-label={`You worked on ${worked} of the last ${v.days.length} days.`}>
        {v.days.map((d) => (
          <i key={d.day} className={d.worked ? 'worked' : undefined} title={`${dayName(d.day)}: ${d.minutes ? minutes(d.minutes) : 'nothing'}`} />
        ))}
      </div>
      <p>
        {v.streak?.text ?? `You worked on ${worked} of the last ${v.days.length} days.`} <span className="muted">{minutes(week)} in the last seven days.</span>
      </p>
      <p className="muted">A day counts after five answers, a game gone through, a lesson, an opening line or a game.</p>
    </section>
  );
}

/** One measure over the owner's games, five at a time: the value now, the line behind it, each point on hover or by arrow key. */
function Trend({ label, unit, points, lowerIsBetter }: { label: string; unit: string; points: SeriesPoint[]; lowerIsBetter: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  const known = points.flatMap((p, i) => (p.value === null ? [] : [{ ...p, value: p.value, i }]));
  const now = known.at(-1);
  if (!now) {
    return (
      <div className="trend">
        <span className="profile-label">{label}</span>
        <span className="profile-value">–</span>
        <span className="muted">Nothing to count yet.</span>
      </div>
    );
  }
  const H = 48;
  const top = Math.max(...known.map((p) => p.value), 1);
  const x = (i: number) => (points.length > 1 ? i / (points.length - 1) : 1);
  const y = (v: number) => H - 5 - (v / top) * (H - 10);
  const here = at === null ? null : (known[at] ?? null);
  const nearest = (f: number) => known.reduce((best, p, k) => (Math.abs(x(p.i) - f) < Math.abs(x(known[best]!.i) - f) ? k : best), 0);
  return (
    <div className="trend">
      <span className="profile-label">{label}</span>
      <span className="profile-value">
        {now.value}
        {unit}
      </span>
      {known.length > 1 ? (
        <div
          className="report-chart trend-chart"
          tabIndex={0}
          role="img"
          aria-label={`${label}, five games at a time, from the start: ${known.map((p) => `${p.value}${unit}`).join(', ')}. ${lowerIsBetter ? 'Lower' : 'Higher'} is better.`}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setAt(nearest((e.clientX - box.left) / box.width));
          }}
          onPointerLeave={() => setAt(null)}
          onFocus={() => setAt((c) => c ?? known.length - 1)}
          onBlur={() => setAt(null)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            setAt((c) => Math.max(0, Math.min(known.length - 1, (c ?? known.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1))));
          }}
        >
          <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" aria-hidden="true">
            <polyline points={known.map((p) => `${(x(p.i) * 100).toFixed(2)},${y(p.value).toFixed(2)}`).join(' ')} className="report-chart-line" />
            {here && <line x1={x(here.i) * 100} y1="0" x2={x(here.i) * 100} y2={H} className="report-chart-hair" />}
          </svg>
          <i className="report-chart-dot here" style={{ left: `${x((here ?? now).i) * 100}%`, top: `${(y((here ?? now).value) / H) * 100}%` }} />
          {here && (
            <span className={`report-chart-tip${x(here.i) > 0.5 ? ' left' : ''}`} style={x(here.i) > 0.5 ? { right: `${(1 - x(here.i)) * 100}%` } : { left: `${x(here.i) * 100}%` }}>
              <b>
                {here.value}
                {unit}
              </b>
              <span>
                {here.games} {here.games === 1 ? 'game' : 'games'}, {date(here.from)}
                {date(here.from) === date(here.to) ? '' : ` to ${date(here.to)}`}
              </span>
            </span>
          )}
        </div>
      ) : (
        <span className="muted">A line appears after five more games.</span>
      )}
      <span className="muted">{lowerIsBetter ? 'Lower is better' : 'Higher is better'}</span>
    </div>
  );
}

const LABEL = Object.fromEntries(MEASURES.map((m) => [m.key, m])) as Record<MeasureKey, (typeof MEASURES)[number]>;

function Change({ e }: { e: Experiment }) {
  return (
    <tr>
      <td>{date(e.at)}</td>
      <td>
        {e.label} <span className="muted">{`${e.before} → ${e.after}`}</span>
      </td>
      {e.enough ? (
        e.measures.map((m) => (
          <td key={m.key} className="num">
            {m.before === null || m.after === null ? '–' : `${m.before}${LABEL[m.key].unit} → ${m.after}${LABEL[m.key].unit}`}
          </td>
        ))
      ) : (
        <td colSpan={e.measures.length} className="muted">
          Too few games to compare: {e.games.before} before, {e.games.after} after.
        </td>
      )}
    </tr>
  );
}

function Progress({ p }: { p: TodayProgress }) {
  const [table, setTable] = useState(false);
  const points = p.series.blunders;
  return (
    <section className="today-progress" aria-label="What is improving">
      <header>
        <h3>What is improving</h3>
        <span className="muted">{p.games ? `From ${p.games} analysed ${p.games === 1 ? 'game' : 'games'}, five at a time` : ''}</span>
        {points.length > 0 && (
          <button className="link" onClick={() => setTable(!table)} aria-pressed={table}>
            {table ? 'Show the lines' : 'Show the numbers'}
          </button>
        )}
      </header>
      {points.length === 0 ? (
        <p className="muted">This is counted from your own games, five at a time. Go through five of them and the first figures are here.</p>
      ) : table ? (
        <table className="today-table">
          <thead>
            <tr>
              <th scope="col">Games</th>
              {MEASURES.map((m) => (
                <th scope="col" key={m.key} className="num">
                  {m.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.map((x, i) => (
              <tr key={x.from}>
                <td>
                  {date(x.from)} to {date(x.to)}
                </td>
                {MEASURES.map((m) => {
                  const value = p.series[m.key][i]?.value ?? null;
                  return (
                    <td key={m.key} className="num">
                      {value === null ? '–' : `${value}${m.unit}`}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="trends">
          {MEASURES.map((m) => (
            <Trend key={m.key} label={m.label} unit={m.unit} points={p.series[m.key]} lowerIsBetter={m.lowerIsBetter} />
          ))}
        </div>
      )}
      {p.ratings.length > 0 && (
        <div className="today-ratings">
          <h4>Your rating</h4>
          {p.ratings.map((r) => (
            <p key={r.name}>
              <b>{r.name}</b> {r.now}
              {r.range ? `. In a month probably between ${r.range.low} and ${r.range.high}, if you go on as now.` : '. '}
              {!r.range && <span className="muted">A guess for next month needs 15 games over two weeks.</span>}
            </p>
          ))}
          <p className="muted">The rating follows the figures above, slowly and with luck in it. Those are what you can work on.</p>
        </div>
      )}
      {p.experiments.length > 0 && (
        <details className="today-experiments">
          <summary>What changed after each setting</summary>
          <p className="muted">The ten games before a change beside the ten after it. Other things change too, so read it as a hint.</p>
          <table className="today-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Setting</th>
                {MEASURES.map((m) => (
                  <th scope="col" key={m.key} className="num">
                    {m.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {p.experiments.map((e) => (
                <Change key={`${e.at}${e.key}`} e={e} />
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

export function TodayTab({ s }: { s: Store }) {
  const v = s.today;
  if (!v) return null;
  const time = setting<number>(s, 'study.minutes', 30);
  const times = [...new Set([...TIMES, time])].sort((a, b) => a - b);
  return (
    <main className="layout today">
      <section className="today-main">
        <header className="today-head">
          <h2>Today</h2>
          {!v.session && (
            <div className="today-time">
              <span className="field-label">Time today</span>
              <Segmented label="Time today" value={String(time)} onChange={(x) => send({ type: 'setting', key: 'study.minutes', value: Number(x) })} options={times.map((t) => ({ value: String(t), label: `${t} min` }))} />
            </div>
          )}
        </header>
        {v.tilt && (
          <div className="today-tilt" role="status">
            <p>{v.tilt.text}</p>
            <button className="btn small" onClick={() => send({ type: 'library', action: 'open', id: v.tilt!.game })}>
              Look at the last one
            </button>
            <button className="icon-btn plain" onClick={() => send({ type: 'today', action: 'tilt_seen' })} aria-label="I have read this" title="I have read this">
              <X size={16} strokeWidth={2} />
            </button>
          </div>
        )}
        {v.slow && !v.session && <p className="today-last">{v.slow}</p>}
        {v.last && !v.session && (
          <p className="today-last">
            <span className="muted">Last time ({date(v.last.at)}):</span> {v.last.text}
            {v.last.note && (
              <>
                {' '}
                <span className="muted">Your note:</span> {v.last.note}
              </>
            )}
          </p>
        )}
        {v.session ? (
          <Session key={v.session.status} v={v.session} />
        ) : v.plans.length ? (
          <ul className="plans">
            {v.plans.map((p) => (
              <Plan key={p.id} p={p} />
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing is waiting yet. Fetch your games on the My games tab, or open a lesson: the plan is made from what you do.</p>
        )}
        <Days v={v} />
        {s.progress && <Progress p={s.progress} />}
      </section>
      <aside className="pane pane-right">
        <BoardCoach s={s} shows="your plan and your progress" thread={(m) => !!m.today} suggestions={['What should I do first today?', 'What am I getting better at?', 'Why these steps?']} />
      </aside>
    </main>
  );
}
