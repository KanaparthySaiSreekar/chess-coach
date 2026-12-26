// Practice on the Openings tab (feature D14, WP 8.20). The owner picks what to practise (one of their
// openings, one of its chapters, the traps, or everything), says how, and presses Start. In whole lines
// the app plays the opponent's moves and the owner plays theirs, from the first move; nothing is shown
// before they have tried. What waits for the owner's yes is said here, with the yes one click away.

import { ArrowRight, Check, Circle, Lightbulb, Play, RotateCcw, SkipForward, X } from 'lucide-react';
import { Fragment, useEffect, useRef } from 'react';
import { type Color, type OpeningView, type RepBrowserView, type WordsBy } from '@chess-coach/core';
import { Message } from './CoachPanel.tsx';
import { San } from './San.tsx';
import { send, setting, type Store } from './store.ts';
import { Segmented } from './ui.tsx';

type Rep = RepBrowserView['repertoires'][number];
const side = (c: Color) => (c === 'white' ? 'White' : 'Black');
const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;

/** Who wrote a move's words (D13), as the page says it: generated text is never shown as if it came from a book. */
export const WORDS_BY: Record<WordsBy, string> = {
  facts: "Phrased by the app from the engine's checked facts",
  claude: "Written by Claude from the engine's checked facts, and checked against them",
  owner: 'Your own words',
};

/** What is chosen, with how its lines stand. */
export type Choice = { kind: 'rep'; rep: Rep; chapter?: string; live: number; waiting: number } | { kind: 'traps' } | { kind: 'all'; live: number; waiting: number } | { kind: 'none' };

export function choiceOf(s: Store): Choice {
  const reps = s.repbrowser?.repertoires ?? [];
  const scope = s.opening?.scope;
  if (scope?.traps) return { kind: 'traps' };
  const rep = scope && scope.repertoire !== null ? reps.find((r) => r.id === scope.repertoire) : undefined;
  if (rep) {
    const chapter = rep.chapters?.find((c) => c.name === scope!.chapters?.[0]);
    return { kind: 'rep', rep, chapter: chapter?.name, live: (chapter ?? rep).live, waiting: (chapter ?? rep).waiting };
  }
  if (!reps.length) return { kind: 'none' };
  return { kind: 'all', live: reps.reduce((n, r) => n + r.live, 0), waiting: reps.reduce((n, r) => n + r.waiting, 0) };
}

/** How a choice stands, in a few words: learned so far, or waiting for the owner's yes. */
function standing(live: number, waiting: number, stat: { lines: number; learned: number; due: number } | undefined, showLines: boolean): string {
  if (!live) return waiting ? `${lines(waiting)}, waiting for your yes` : 'No lines';
  const parts = showLines && stat?.lines ? [`${stat.learned} of ${stat.lines} learned`] : [`${lines(live)} ready`];
  if (stat?.due) parts.push(`${stat.due} due`);
  if (waiting) parts.push(`${waiting} waiting`);
  return parts.join(' · ');
}

/** The left pane: what to practise. A click chooses it (and ends the line being played). */
export function PracticePicker({ s }: { s: Store }) {
  const reps = s.repbrowser?.repertoires ?? [];
  const v = s.opening;
  const c = choiceOf(s);
  const byLines = v?.drill !== 'positions' || !!v?.scope?.traps;
  const pick = (repertoire: number | null, chapter?: string, traps?: boolean) => send({ type: 'opening', action: 'scope', repertoire, chapters: chapter ? [chapter] : undefined, traps });
  const stats = (r: Rep) => {
    const x = v?.scopes?.find((y) => y.id === r.id);
    return x ? { lines: x.lines, learned: x.learned, due: x.chapters.reduce((n, ch) => n + ch.due, 0) } : undefined;
  };
  const rep = c.kind === 'rep' ? c.rep : undefined;
  return (
    <>
      <section className="pane-section rep-list practice-pick" aria-label="What to practise">
        <header className="pane-head">
          <h2>What to practise</h2>
        </header>
        <ul>
          {reps.map((r) => (
            <li key={r.id}>
              <button className={`rep-pick${rep?.id === r.id ? ' on' : ''}`} aria-pressed={rep?.id === r.id} onClick={() => pick(r.id)}>
                <span className="rep-pick-name">
                  <span className={`turn-dot ${r.colour}`} aria-hidden="true" /> {r.name}
                </span>
                <span className="muted">
                  You play {side(r.colour)} · {standing(r.live, r.waiting, stats(r), byLines)}
                </span>
              </button>
            </li>
          ))}
          {reps.filter((r) => r.live > 0).length > 1 && (
            <li>
              <button className={`rep-pick${c.kind === 'all' ? ' on' : ''}`} aria-pressed={c.kind === 'all'} onClick={() => pick(null)}>
                <span className="rep-pick-name">All my openings</span>
                <span className="muted">White and Black, mixed</span>
              </button>
            </li>
          )}
          {!!v?.traps && (
            <li>
              <button className={`rep-pick${c.kind === 'traps' ? ' on' : ''}`} aria-pressed={c.kind === 'traps'} onClick={() => pick(null, undefined, true)}>
                <span className="rep-pick-name">Opening traps</span>
                <span className="muted">{v.traps} to know, one position each</span>
              </button>
            </li>
          )}
        </ul>
      </section>
      {rep?.chapters && rep.chapters.length > 0 && (
        <section className="pane-section rep-chapter-list practice-pick" aria-label="Which chapter">
          <header className="pane-head">
            <h2>Chapter</h2>
          </header>
          <ul>
            <li>
              <button className={`rep-pick${!(c as { chapter?: string }).chapter ? ' on' : ''}`} aria-pressed={!(c as { chapter?: string }).chapter} onClick={() => pick(rep.id)}>
                <span className="rep-pick-name">All chapters</span>
              </button>
            </li>
            {rep.chapters.map((ch) => {
              const stat = v?.scopes?.find((y) => y.id === rep.id)?.chapters.find((y) => y.name === ch.name);
              const on = c.kind === 'rep' && c.chapter === ch.name;
              return (
                <li key={ch.name}>
                  <button className={`rep-pick${on ? ' on' : ''}`} aria-pressed={on} onClick={() => pick(rep.id, ch.name)}>
                    <span className="rep-pick-name">{ch.name}</span>
                    <span className="muted">{standing(ch.live, ch.waiting, stat, byLines)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

/** The right pane before a sitting: what is chosen, how to practise it, and Start. */
export function PracticeSetup({ s, v, onReview }: { s: Store; v: OpeningView; onReview: () => void }) {
  const c = choiceOf(s);
  const start = () => send({ type: 'opening', action: 'next' });
  if (c.kind === 'none') {
    return (
      <section className="pane-section practice-setup">
        <p className="thread-empty-title">No openings yet</p>
        <p className="muted">Build one, or import one, and it can be practised here.</p>
        <button className="btn primary" onClick={onReview}>
          Build or import…
        </button>
      </section>
    );
  }
  const name = c.kind === 'traps' ? 'Opening traps' : c.kind === 'all' ? 'All my openings' : c.rep.name;
  const live = c.kind === 'traps' ? (v.traps ?? 0) : c.live;
  const waiting = c.kind === 'traps' ? 0 : c.waiting;
  // the yes, and then straight into the first line
  const approve = () => {
    if (c.kind !== 'rep') return;
    if (c.chapter) send({ type: 'content', action: 'approve_chapter', repertoire: c.rep.id, chapter: c.chapter });
    else send({ type: 'content', action: 'approve_all', repertoire: c.rep.id });
  };
  const drill = setting<'lines' | 'positions'>(s, 'openings.drill', 'lines');
  const newMoves = setting<'ask' | 'show'>(s, 'openings.newMoves', 'ask');
  const depthSetting = s.settings.find((x) => x.key === 'repertoire.depth');
  const set = (key: string, value: unknown) => {
    send({ type: 'setting', key, value });
    send({ type: 'opening', action: 'close' });
  };
  return (
    <section className="pane-section practice-setup">
      <div>
        <p className="thread-empty-title">{name}</p>
        {c.kind === 'rep' && (
          <p className="muted">
            {c.chapter ? `${c.chapter} · ` : ''}You play {side(c.rep.colour)}
          </p>
        )}
      </div>
      {!live ? (
        c.kind === 'rep' && waiting > 0 ? (
          <>
            <p>
              {waiting === 1 ? 'This line has' : `These ${lines(waiting)} have`} passed every check. {waiting === 1 ? 'It needs' : 'They need'} your yes before you practise {waiting === 1 ? 'it' : 'them'}.
            </p>
            {!c.chapter && (c.rep.chapters?.length ?? 0) > 1 && <p className="muted">To start smaller, pick one chapter on the left.</p>}
            <button className="btn primary big" onClick={() => (approve(), start())}>
              <Check size={16} strokeWidth={2.2} aria-hidden="true" />
              Approve {waiting === 1 ? 'it' : `all ${waiting}`} and start
            </button>
            <button className="link" onClick={onReview}>
              Look {waiting === 1 ? 'it' : 'them'} over first
            </button>
          </>
        ) : (
          <p className="muted">{c.kind === 'all' && waiting > 0 ? 'Your openings are checked and waiting for your yes. Pick one on the left to start.' : 'Nothing to practise here yet.'}</p>
        )
      ) : (
        <>
          {v.lines && v.lines.total > 0 && (
            <p>
              <strong>
                {v.lines.learned} of {lines(v.lines.total)}
              </strong>{' '}
              learned{v.due ? `, ${v.due} ${v.due === 1 ? 'position' : 'positions'} due again` : ''}.
            </p>
          )}
          {c.kind !== 'traps' && (
            <div className="practice-field">
              <span className="field-label">Practise</span>
              <Segmented
                className="wide"
                label="How to practise"
                value={drill}
                onChange={(x) => set('openings.drill', x)}
                options={[
                  { value: 'lines', label: 'Whole lines', title: 'The app plays their moves, you play yours, from the first move' },
                  { value: 'positions', label: 'Single positions', title: 'One position at a time, like flash cards' },
                ]}
              />
            </div>
          )}
          <div className="practice-field">
            <span className="field-label">A move I haven't met</span>
            <Segmented
              className="wide"
              label="A move I have not met yet"
              value={newMoves}
              onChange={(x) => set('openings.newMoves', x)}
              options={[
                { value: 'ask', label: 'Ask me first', title: 'You try it; a hint and the answer are one click away' },
                { value: 'show', label: 'Show me first', title: 'New moves are shown, then asked from memory' },
              ]}
            />
          </div>
          {c.kind !== 'traps' && depthSetting?.options && (
            <label className="practice-field">
              <span className="field-label">How far each line goes</span>
              <select value={String(depthSetting.value)} onChange={(e) => set('repertoire.depth', e.target.value)}>
                {depthSetting.options.map((o) => (
                  <option key={o} value={o}>
                    {o === 'auto' ? (depthSetting.value === 'auto' && v.depth !== undefined ? `For my level (${v.depth} of my moves)` : 'For my level') : `${o} of my moves`}
                  </option>
                ))}
              </select>
            </label>
          )}
          {v.problem ? (
            <>
              <p className="muted">{v.problem}</p>
              <button className="btn primary big" onClick={() => send({ type: 'opening', action: 'learn_new' })}>
                <Play size={16} strokeWidth={2.2} aria-hidden="true" />
                {v.lines ? 'Learn a new line now' : 'Practise anyway'}
              </button>
            </>
          ) : (
            <button className="btn primary big" onClick={start}>
              <Play size={16} strokeWidth={2.2} aria-hidden="true" />
              Start
            </button>
          )}
          {waiting > 0 && (
            <p className="muted practice-note">
              {lines(waiting)} more {waiting === 1 ? 'waits' : 'wait'} for your yes.{' '}
              {c.kind === 'rep' ? (
                <button className="link" onClick={approve}>
                  Approve {waiting === 1 ? 'it' : 'them'}
                </button>
              ) : (
                <button className="link" onClick={onReview}>
                  Look at them
                </button>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** What is being practised, always on the screen, with the way back to the choice. */
export function PracticeHead({ s, v }: { s: Store; v: OpeningView }) {
  const c = choiceOf(s);
  const what = v.trap ? 'Opening traps' : (v.repertoire ?? (c.kind === 'rep' ? c.rep.name : 'All my openings'));
  return (
    <div className="practice-head">
      <div className="practice-what">
        <span className="walk-label">Practising</span>
        <strong>{what}</strong>
        <span className="muted">
          {v.chapter ? `${v.chapter} · ` : ''}you play {side(v.you)}
        </span>
      </div>
      <button className="btn small" onClick={() => send({ type: 'opening', action: 'close' })} title="Stop here and choose something else">
        Change
      </button>
    </div>
  );
}

const RESULT_WORDS = { new: 'new', right: 'right', slip: 'right after a slip', missed: 'shown' } as const;

/** One dot for each of the owner's moves in the line: how those so far went, and how many are left. */
function Progress({ v }: { v: OpeningView }) {
  const mine = v.run!.moves.filter((m) => m.mine);
  const done = mine.filter((m) => m.result).length;
  return (
    <div className="run-progress" role="img" aria-label={`${done} of your ${v.run!.total} moves played`}>
      {Array.from({ length: v.run!.total }, (_, i) => {
        const r = mine[i]?.result;
        return (
          <span key={i} className={`run-dot${r ? ` ${r}` : ''}${!r && i === done ? ' now' : ''}`} title={r ? `${mine[i]!.san}: ${RESULT_WORDS[r]}` : undefined}>
            {r === 'missed' ? <X size={11} strokeWidth={3} /> : r ? <Check size={11} strokeWidth={3} /> : <Circle size={7} strokeWidth={3} />}
          </span>
        );
      })}
    </div>
  );
}

/** The moves played so far in the line. */
function LineMoves({ v, figurine }: { v: OpeningView; figurine: boolean }) {
  const whiteFirst = v.startFen.split(' ')[1] !== 'b';
  const firstNo = Number(v.startFen.split(' ')[5] ?? 1);
  if (!v.run!.moves.length) return null;
  return (
    <p className="run-moves" aria-label="The moves so far">
      {v.run!.moves.map((m, i) => {
        const white = whiteFirst ? i % 2 === 0 : i % 2 === 1;
        const no = firstNo + Math.floor((i + (whiteFirst ? 0 : 1)) / 2);
        return (
          <Fragment key={i}>
            {white && <span className="crumb-no">{no}.</span>}
            {!white && i === 0 && <span className="crumb-no">{no}…</span>}
            <span className={`run-move${m.mine ? ' mine' : ''}`}>
              <San san={m.san} by={white ? 'white' : 'black'} figurine={figurine} />
            </span>{' '}
          </Fragment>
        );
      })}
    </p>
  );
}

function Words({ why, idea, by }: { why?: string; idea?: string; by?: WordsBy }) {
  if (!why && !idea) return null;
  return (
    <>
      {why && <p className="opening-words">{why}</p>}
      {idea && <p className="opening-words idea">{idea}</p>}
      {by && <p className="words-source">{WORDS_BY[by]}</p>}
    </>
  );
}

/** A line being played (D14): the app plays the opponent's moves, the owner theirs. */
export function LineRun({ s, v }: { s: Store; v: OpeningView }) {
  const figurine = setting(s, 'display.notation', 'figurine') === 'figurine';
  const run = v.run!;
  const main = useRef<HTMLButtonElement>(null);
  // Enter goes on: the button that does it has the focus when the line waits for the owner
  const waits = run.waits || v.status === 'memory' || v.status === 'done';
  useEffect(() => {
    if (waits) main.current?.focus();
  }, [waits, v.status]);
  const mine = run.moves.filter((m) => m.mine);
  const right = mine.filter((m) => m.result === 'right').length;
  const wrong = mine.filter((m) => m.result === 'missed' || m.result === 'slip');
  const said = s.thread.filter((m) => m.drill !== undefined && run.ids.includes(m.drill) && Date.parse(m.at) >= run.since);
  const thinking = s.status?.state === 'thinking' || s.status?.state === 'retrying';
  const limitReached = v.newPerDay !== undefined && (v.newToday ?? 0) >= v.newPerDay && !!v.lines && v.lines.learned < v.lines.total;
  const san = v.move && <San san={v.move.san} by={v.you} figurine={figurine} />;
  const played = v.played && <San san={v.played} by={v.you} figurine={figurine} />;

  return (
    <section className={`pane-section opening-card run ${v.status}`}>
      <PracticeHead s={s} v={v} />
      <Progress v={v} />
      <LineMoves v={v} figurine={figurine} />
      <div className="run-task" role="status">
        {v.status === 'learn' && <p className="puzzle-task">New: play {san}.</p>}
        {v.status === 'ask' && (
          <>
            <p className={`puzzle-task${played ? ' wrong' : ''}`}>{played ? <>Not {played}. Try once more.</> : v.hintAt ? 'Move this piece.' : 'Your move?'}</p>
            {v.punish && <p className="opening-punish">Their last move was a mistake: punish it.</p>}
          </>
        )}
        {v.status === 'wrong' && (
          <p className="puzzle-task wrong">
            {played ? <>Not {played}. </> : null}The move is {san}: play it.
          </p>
        )}
        {v.status === 'reply' && <p className="puzzle-task right">{run.prev ? 'Right. They answer…' : 'They start…'}</p>}
        {v.status === 'right' && <p className={`puzzle-task${run.waits ? '' : ' right'}`}>{run.waits ? <>That's it: {san}.</> : 'Right.'}</p>}
        {v.status === 'memory' && <p className="puzzle-task">That was the line. Now play it from memory.</p>}
        {v.status === 'done' && (
          <>
            <p className={`puzzle-task${wrong.length ? '' : ' right'}`}>{wrong.length ? `Line done: ${right} of ${run.total} right first time.` : 'Line done, every move right.'}</p>
            {wrong.length > 0 && (
              <p className="muted">
                To practise:{' '}
                {wrong.map((m, i) => (
                  <Fragment key={i}>
                    {i > 0 && ', '}
                    <San san={m.san} by={v.you} figurine={figurine} />
                  </Fragment>
                ))}
              </p>
            )}
          </>
        )}
      </div>
      {(v.status === 'learn' || v.status === 'wrong' || (v.status === 'right' && run.waits)) && <Words why={v.why} idea={v.idea} by={v.wordsBy} />}
      {(v.status === 'ask' || v.status === 'reply' || v.status === 'done') && run.prev?.why && (
        <div className="run-prev">
          <span className="walk-label">
            Why <San san={run.prev.san} by={v.you} figurine={figurine} />
          </span>
          <Words why={run.prev.why} by={run.prev.wordsBy} />
        </div>
      )}
      {said.length > 0 && (
        <div className="drill-thread" aria-live="polite">
          {said.map((m) => (
            <Message key={m.id} m={m} />
          ))}
        </div>
      )}
      {thinking && v.status !== 'ask' && <p className="muted drill-thinking">The coach is thinking…</p>}
      <div className="play-actions puzzle-actions">
        {v.status === 'ask' && (
          <>
            <button className="btn" disabled={!!v.hintAt} onClick={() => send({ type: 'opening', action: 'hint' })} title="Shows which piece to move">
              <Lightbulb size={15} strokeWidth={1.9} aria-hidden="true" />
              Hint
            </button>
            <button className="btn" onClick={() => send({ type: 'opening', action: 'show' })}>
              Show me
            </button>
          </>
        )}
        {v.status === 'right' && run.waits && (
          <button ref={main} className="btn primary" onClick={() => send({ type: 'opening', action: 'continue' })}>
            <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
            Continue
          </button>
        )}
        {v.status === 'memory' && (
          <button ref={main} className="btn primary" onClick={() => send({ type: 'opening', action: 'continue' })}>
            <Play size={15} strokeWidth={2} aria-hidden="true" />
            Play it from memory
          </button>
        )}
        {v.status === 'done' && (
          <>
            {wrong.length > 0 && (
              <button ref={main} className="btn primary" onClick={() => send({ type: 'opening', action: 'again' })}>
                <RotateCcw size={15} strokeWidth={2} aria-hidden="true" />
                Play it again
              </button>
            )}
            <button ref={wrong.length ? undefined : main} className={`btn${wrong.length ? '' : ' primary'}`} onClick={() => send({ type: 'opening', action: 'next' })}>
              <SkipForward size={15} strokeWidth={2} aria-hidden="true" />
              Next line
            </button>
            {!wrong.length && (
              <button className="btn" onClick={() => send({ type: 'opening', action: 'again' })}>
                <RotateCcw size={15} strokeWidth={2} aria-hidden="true" />
                Again
              </button>
            )}
          </>
        )}
      </div>
      {v.status === 'done' && limitReached && (
        <p className="muted practice-note">
          You have met today's {v.newPerDay} new positions, so the next line is one you know.{' '}
          <button className="link" onClick={() => send({ type: 'opening', action: 'learn_new' })}>
            Learn a new line anyway
          </button>
        </p>
      )}
      {v.status !== 'done' && (
        <p className="practice-note run-foot">
          <button className="link" onClick={() => send({ type: 'opening', action: 'again' })}>
            Start the line over
          </button>
          <button className="link" onClick={() => send({ type: 'opening', action: 'next' })}>
            Another line
          </button>
        </p>
      )}
    </section>
  );
}
