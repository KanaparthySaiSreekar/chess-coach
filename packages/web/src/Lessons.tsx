// The Lessons tab (features F1, F5, I5, F7; Phase 9). On the left the path: the bands with their
// lessons, what the owner's own play says about moving on, the model games and the board-vision
// drills. In the middle the board; on the right the step under way, in the lesson's own checked
// words, with the coach below it to ask at any time.

import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Eye, Lightbulb, RotateCcw, X } from 'lucide-react';
import type { BandView, LessonView, VisionDrill } from '@chess-coach/core';
import { Board } from './Board.tsx';
import { BoardCoach } from './OpeningCoach.tsx';
import { San } from './San.tsx';
import { ofThisGo, playTick, send, setting, type Store } from './store.ts';
import { VisionList, VisionResultCard, VisionRound } from './Vision.tsx';

const RULE = { true: 'met', false: 'not yet', null: 'not known yet' } as const;

function Mark({ done, started }: { done: boolean; started?: boolean }) {
  return (
    <span className={`eg-mark${done ? ' solved' : started ? ' started' : ''}`} role="img" aria-label={done ? 'done' : started ? 'begun' : 'not done yet'}>
      {done ? <Check size={12} strokeWidth={2.6} aria-hidden="true" /> : null}
    </span>
  );
}

function Band({ b, on }: { b: BandView; on?: number }) {
  const known = b.moveOn.filter((r) => r.met === true).length;
  return (
    <li className="eg-topic">
      <p className="eg-topic-name">
        {b.band} · {b.name}
      </p>
      <ul>
        {b.lessons.map((l) => (
          <li key={l.id}>
            <button className={`eg-pick${on === l.id ? ' on' : ''}`} onClick={() => send({ type: 'lesson', action: 'open', id: l.id })} title={l.about}>
              <Mark done={l.done} started={l.started} />
              <span className="eg-pick-name">{l.title}</span>
              {l.suggested && <span className="lesson-next">next</span>}
            </button>
          </li>
        ))}
      </ul>
      <details className="move-on">
        <summary>
          Move on when… <span className="muted">{known} of {b.moveOn.length}</span>
        </summary>
        <ul>
          {b.moveOn.map((r) => (
            <li key={r.text} className={r.met === true ? 'met' : undefined}>
              <span className={`eg-mark${r.met === true ? ' solved' : ''}`} role="img" aria-label={RULE[`${r.met}`]}>
                {r.met === true ? <Check size={12} strokeWidth={2.6} aria-hidden="true" /> : null}
              </span>
              <span>
                {r.text}
                <span className="muted"> · {r.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function Moves({ v, figurine }: { v: LessonView; figurine: boolean }) {
  if (!v.moves.length) return null;
  const first = v.moves[0]!.by;
  return (
    <p className="convert-moves" aria-label="The moves so far">
      {v.moves.map((m, i) => {
        const n = Math.floor((i + (first === 'black' ? 1 : 0)) / 2) + 1;
        return (
          <span key={i} className={i === v.moves.length - 1 ? 'now' : undefined}>
            {i > 0 && ' '}
            {v.kind === 'game' && m.by === 'white' && <span className="muted">{n}.</span>}
            <San san={m.san} by={m.by} figurine={figurine} />
          </span>
        );
      })}
    </p>
  );
}

/** What there is to do now: the buttons under the words. */
function Actions({ v }: { v: LessonView }) {
  const go = (label: string, primary = true) => (
    <button className={`btn${primary ? ' primary' : ''}`} disabled={!v.canGoOn} onClick={() => send({ type: 'lesson', action: 'next' })}>
      {label}
      <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
    </button>
  );
  if (v.phase === 'finished')
    return (
      <>
        {v.suggestion?.id !== undefined && v.suggestion.id !== v.id && (
          <button className="btn primary" onClick={() => send({ type: 'lesson', action: 'open', id: v.suggestion!.id! })}>
            Next lesson
            <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        <button className="btn" onClick={() => send({ type: 'lesson', action: 'open', id: v.id!, again: true })}>
          <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
          Go through it again
        </button>
      </>
    );
  if (v.phase === 'watch') {
    const last = (v.at ?? 0) >= (v.total ?? 0);
    return (
      <>
        <button className="btn" disabled={!v.at} onClick={() => send({ type: 'lesson', action: 'back' })} aria-label="One move back">
          <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
          Back
        </button>
        {go(last ? (v.kind === 'game' ? 'Finish' : 'Go on') : 'Next move')}
      </>
    );
  }
  if (v.phase === 'solve')
    return (
      <>
        <button className="btn" disabled={!v.yourTurn} onClick={() => send({ type: 'lesson', action: 'hint' })}>
          <Lightbulb size={15} strokeWidth={1.9} aria-hidden="true" />
          {v.nextHint === 'arrow' ? 'Show the move' : 'Hint'}
        </button>
        <button className="btn" disabled={v.busy} onClick={() => send({ type: 'lesson', action: 'show' })}>
          <Eye size={15} strokeWidth={1.9} aria-hidden="true" />
          Show the answer
        </button>
      </>
    );
  return go(v.phase === 'missing' ? 'Skip this step' : v.phase === 'endgame' ? 'Go on' : (v.at ?? 0) < (v.total ?? 0) ? 'Next one' : 'Go on');
}

function Step({ s, v, figurine }: { s: Store; v: LessonView; figurine: boolean }) {
  const set = v.kind === 'lesson' && v.at !== undefined && v.phase !== 'watch' && (v.total ?? 0) > 1;
  return (
    <>
      <section className="pane-section eg-side lesson-step">
        <header className="lesson-head">
          <div>
            <h2>{v.title}</h2>
            <p className="muted">{v.players ?? v.about}</p>
          </div>
          <button className="icon-btn" onClick={() => send({ type: 'lesson', action: 'close' })} aria-label="Close the lesson" title="Close (your place is kept)">
            <X size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        </header>
        {v.steps.length > 1 && (
          <ol className="lesson-steps" aria-label="The steps of this lesson">
            {v.steps.map((x, i) => (
              <li key={i}>
                <button className={x.state} aria-current={x.state === 'now' ? 'step' : undefined} disabled={v.busy} onClick={() => send({ type: 'lesson', action: 'step', step: i })} title={x.title} aria-label={`Step ${i + 1}: ${x.title}`} />
              </li>
            ))}
          </ol>
        )}
        {v.phase !== 'finished' && v.kind === 'lesson' && (
          <p className="muted eg-where">
            {v.steps[v.step ?? 0]?.title}
            {set && ` · ${v.at} of ${v.total}`}
          </p>
        )}
        {v.task && v.phase === 'solve' && <p className="puzzle-task">{v.task}</p>}
        {v.words && (
          <p className="opening-words lesson-words" aria-live="polite">
            {v.words}
          </p>
        )}
        {v.busy && <p className="muted drill-thinking">Setting up the next one…</p>}
        {v.feedback && (
          <div className={`puzzle-says ${v.feedback.tone}`} aria-live="polite">
            {v.feedback.text}
          </div>
        )}
        {v.themes && v.themes.length > 0 && <p className="muted puzzle-themes">The idea: {v.themes.join(' · ')}</p>}
        {v.phase === 'endgame' && v.endgames && (
          <>
            <p className="puzzle-task">Now play it out yourself, against the engine.</p>
            <p className="muted">
              Reach the goal in {v.solve} of these on the Endgames tab, then come back here. A slip shows you the move that kept the win.
            </p>
            <ul className="lesson-list">
              {v.endgames.map((e) => (
                <li key={e.id}>
                  <button
                    className="eg-pick"
                    onClick={() => {
                      send({ type: 'mode', mode: 'endgames' });
                      send({ type: 'endgame', action: 'start', id: e.id });
                    }}
                  >
                    <Mark done={e.solved} />
                    <span className="eg-pick-name">{e.name}</span>
                    <span className="muted eg-goal">play</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {v.phase === 'finished' && v.result && (
          <div className="puzzle-says good" aria-live="polite">
            {v.kind === 'game' ? 'That was the game.' : 'Lesson done.'}
            {v.result.total > 0 && ` You found ${v.result.alone} of ${v.result.total} on your own.`}
          </div>
        )}
        <Moves v={v} figurine={figurine} />
        <div className="play-actions puzzle-actions">
          <Actions v={v} />
        </div>
        {v.from && v.phase !== 'watch' && <p className="muted lesson-source">{v.from}</p>}
      </section>
      {v.phase !== 'endgame' && v.go && (
        <BoardCoach
          s={s}
          shows={v.kind === 'game' ? 'this game' : 'this lesson'}
          thread={ofThisGo(v.go)}
          suggestions={v.phase === 'solve' ? ['What should I look at first?'] : v.kind === 'game' ? ['Why was that move played?', 'What are they up to?'] : ['Why does this work?', 'What if they play something else?']}
        />
      )}
    </>
  );
}

export function LessonsTab({ s }: { s: Store }) {
  const v = s.lesson;
  const vision = s.vision;
  const [played, setPlayed] = useState<VisionDrill | null>(null);
  const round = vision?.round;
  const drill = round?.drill;
  useEffect(() => {
    if (drill) setPlayed(drill);
  }, [drill]);
  const watching = v?.phase === 'watch';
  // the arrow keys walk an example or a game, as they walk the moves on the analysis board
  useEffect(() => {
    if (!watching) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement | null)?.closest('input, textarea, select, [role="dialog"], [role="menu"]')) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      send({ type: 'lesson', action: e.key === 'ArrowRight' ? 'next' : 'back' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [watching]);
  if (!v || !vision) return <main className="layout play puzzles" />;
  const figurine = setting(s, 'display.notation', 'figurine') === 'figurine';
  const idle = v.status === 'idle';
  const start = (d: VisionDrill) => send({ type: 'vision', action: 'start', drill: d });

  return (
    <main className="layout play puzzles endgames-tab lessons-tab">
      <aside className="pane pane-left">
        <section className="pane-section">
          <header className="pane-head">
            <h2>Lessons</h2>
          </header>
          {v.bands.length ? (
            <ol className="eg-ladder">
              {v.bands.map((b) => (
                <Band key={b.band} b={b} on={v.kind === 'lesson' ? v.id : undefined} />
              ))}
            </ol>
          ) : (
            <p className="muted">The lessons are being checked by the engine: they appear here one by one. The first time takes a few minutes.</p>
          )}
        </section>
        {v.games.length > 0 && (
          <section className="pane-section">
            <header className="pane-head">
              <h2>Model games</h2>
            </header>
            <ul className="lesson-list">
              {v.games.map((g) => (
                <li key={g.id}>
                  <button className={`eg-pick${v.kind === 'game' && v.id === g.id ? ' on' : ''}`} onClick={() => send({ type: 'lesson', action: 'open', id: g.id })} title={`${g.players}. ${g.moves} moves, each explained`}>
                    <Mark done={g.done} />
                    <span className="eg-pick-name">{g.title}</span>
                    <span className="muted eg-goal">{g.moves} moves</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="pane-section">
          <header className="pane-head">
            <h2>See the board</h2>
          </header>
          <VisionList v={vision} on={drill} onStart={start} />
        </section>
      </aside>

      {round ? (
        <VisionRound key={round.id} s={s} round={round} />
      ) : (
        <>
          <section className="stage">
            <div className="board-stack">
              <div className="board-pair">
                <Board
                  fen={v.fen}
                  orientation={v.you}
                  interactive={v.yourTurn}
                  movable={v.you}
                  lastMove={v.lastMove}
                  coachShapes={v.shapes}
                  bestArrows={[]}
                  hoverSquares={[]}
                  coordinates={setting(s, 'display.coordinates', true)}
                  theme={setting(s, 'display.boardTheme', 'brown')}
                  resync={s.resync + v.tries + v.misses}
                  onMove={(from, to, promotion) => {
                    playTick();
                    send({ type: 'lesson', action: 'move', from, to, promotion });
                  }}
                />
              </div>
              {!idle && (
                <div className="under-board">
                  <div className="turn">
                    <span className={`turn-dot ${v.fen.split(' ')[1] === 'w' ? 'white' : 'black'}`} aria-hidden="true" />
                    {v.phase === 'solve' ? (v.yourTurn ? 'Your move' : v.busy ? 'One moment…' : 'Their move…') : v.phase === 'watch' ? `Move ${v.at} of ${v.total}` : (v.steps[v.step ?? 0]?.title ?? v.title)}
                  </div>
                </div>
              )}
            </div>
          </section>
          <aside className="pane pane-right play-side puzzle-side">
            {idle ? (
              <section className="pane-section eg-side">
                {played && <VisionResultCard v={vision} drill={played} />}
                {played && (
                  <button className="btn" onClick={() => start(played)}>
                    <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
                    Another round
                  </button>
                )}
                {vision.problem && <p className="muted">{vision.problem}</p>}
                <p className="thread-empty-title">One idea at a time</p>
                <p className="muted">Each lesson shows you an idea, lets you try it, then practises it. Everything in it was checked by the engine, and you can stop anywhere: your place is kept.</p>
                {v.suggestion && <p className="opening-words">{v.suggestion.text}</p>}
                {v.suggestion?.id !== undefined && (
                  <button className="btn primary big" onClick={() => send({ type: 'lesson', action: 'open', id: v.suggestion!.id! })}>
                    Start this lesson
                  </button>
                )}
              </section>
            ) : (
              <Step s={s} v={v} figurine={figurine} />
            )}
          </aside>
        </>
      )}
    </main>
  );
}
