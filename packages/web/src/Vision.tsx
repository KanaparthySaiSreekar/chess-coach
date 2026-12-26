// Board vision on the Lessons tab (features I5, F7; WP 9.5): short rounds for seeing the board. The
// answers are the rules of the board (core/vision.ts), so a click is judged here at once; the server
// makes the positions and keeps the count.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { START_FEN, VISION_DRILLS, answersTwoByTwo, knightHops, nameChoices, nextSquare, squareColour, unguarded, type Color, type VisionDrill, type VisionItem, type VisionView } from '@chess-coach/core';
import { Board } from './Board.tsx';
import { San } from './San.tsx';
import { send, setting, type Store } from './store.ts';

const EMPTY = '8/8/8/8/8/8/8/8 w - - 0 1';
/** how long an answer stays before the next quick question, in ms: longer after a miss, so the right one is seen */
const PAUSE = { right: 350, wrong: 1300 };

type Mark = 'pick' | 'right' | 'wrong' | 'missed';

/** The board with every square a button. In "find the square" a square does not say its name, and where the squares are the question the letters and numbers are left off. */
function SquareBoard({ s, fen, orientation, marks, named, coordinates, disabled, onSquare }: { s: Store; fen: string; orientation: Color; marks: Record<string, Mark>; named: boolean; coordinates: boolean; disabled: boolean; onSquare: (square: string) => void }) {
  const squares = useMemo(() => {
    const out: string[] = [];
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) out.push(orientation === 'white' ? `${'abcdefgh'[col]}${8 - row}` : `${'hgfedcba'[col]}${row + 1}`);
    return out;
  }, [orientation]);
  return (
    <div className="square-board">
      <Board fen={fen} orientation={orientation} interactive={false} coachShapes={[]} bestArrows={[]} hoverSquares={[]} coordinates={coordinates} theme={setting(s, 'display.boardTheme', 'brown')} resync={s.resync} onMove={() => {}} />
      <div className="square-grid" role="group" aria-label="The squares of the board">
        {squares.map((q) => (
          <button key={q} type="button" data-square={q} className={marks[q] ? `mark-${marks[q]}` : undefined} aria-label={named ? q : 'a square'} aria-pressed={marks[q] === 'pick'} disabled={disabled} onClick={() => onSquare(q)} />
        ))}
      </div>
    </div>
  );
}

type Question = { square?: string; choices?: string[]; item?: VisionItem; answer: string[] };

function ask(drill: VisionDrill, n: number, items: VisionItem[] | undefined, last?: string): Question {
  if (drill === 'unguarded') {
    const item = items![n]!;
    return { item, answer: unguarded(item.fen, item.you === 'white' ? 'black' : 'white') };
  }
  if (drill === 'twobytwo') return { item: items![n]!, answer: [] };
  const square = nextSquare(Math.random, last);
  if (drill === 'knight') return { square, answer: knightHops(square) };
  if (drill === 'name') return { square, choices: nameChoices(square, Math.random), answer: [square] };
  return { square, answer: [drill === 'colour' ? squareColour(square) : square] };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export function VisionRound({ s, round }: { s: Store; round: NonNullable<VisionView['round']> }) {
  const { drill, items } = round;
  const def = VISION_DRILLS.find((d) => d.id === drill)!;
  const length = items ? Math.min(def.length, items.length) : def.length;
  const you = setting<string>(s, 'vision.side', 'white');
  const [n, setN] = useState(0);
  const [q, setQ] = useState<Question>(() => ask(drill, 0, items));
  const [picks, setPicks] = useState<string[]>([]);
  const [result, setResult] = useState<{ ok: boolean; said?: string; chose?: string } | null>(null);
  const right = useRef(0);
  const spent = useRef(0);
  const since = useRef(performance.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const quick = drill === 'find' || drill === 'name' || drill === 'colour';
  const orientation: Color = q.item ? q.item.you : you === 'black' ? 'black' : 'white';

  const next = () => {
    if (n + 1 >= length) return send({ type: 'vision', action: 'done', id: round.id, right: right.current, asked: length, ms: Math.round(spent.current) });
    setN(n + 1);
    setQ(ask(drill, n + 1, items, q.square));
    setPicks([]);
    setResult(null);
    since.current = performance.now();
  };
  // only the time spent looking counts, not the time the answer is shown
  const settle = (ok: boolean, more: { said?: string; chose?: string } = {}) => {
    spent.current += performance.now() - since.current;
    if (ok) right.current++;
    setResult({ ok, ...more });
  };
  // a quick question moves on by itself
  useEffect(() => {
    if (!result || !quick) return;
    timer.current = setTimeout(next, result.ok ? PAUSE.right : PAUSE.wrong);
    return () => void (timer.current && clearTimeout(timer.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const choose = (answer: string) => {
    if (!result) settle(q.answer.includes(answer), { chose: answer });
  };
  const onSquare = (square: string) => {
    if (result) return;
    if (drill === 'find') return choose(square);
    if (drill === 'twobytwo') {
      if (!picks.length || picks[0] === square) return setPicks(picks.length ? [] : [square]);
      const r = answersTwoByTwo(q.item!, picks[0]!, square);
      setPicks([picks[0]!, square]);
      return settle(r.ok, { said: r.ok ? `${r.san} is checkmate.` : r.san ? `${r.san} is not checkmate there.` : 'That move is not possible after those two.' });
    }
    if (drill === 'knight' || drill === 'unguarded') setPicks(picks.includes(square) ? picks.filter((x) => x !== square) : [...picks, square]);
  };
  const check = () => settle(picks.length === q.answer.length && picks.every((x) => q.answer.includes(x)));

  const marks: Record<string, Mark> = {};
  if (drill === 'name') marks[q.square!] = 'pick';
  if (drill === 'find' && result) {
    marks[q.square!] = 'right';
    if (!result.ok && result.chose) marks[result.chose] = 'wrong';
  }
  if (drill === 'knight' || drill === 'unguarded') {
    for (const x of picks) marks[x] = !result ? 'pick' : q.answer.includes(x) ? 'right' : 'wrong';
    if (result) for (const x of q.answer) if (!picks.includes(x)) marks[x] = 'missed';
  }
  if (drill === 'twobytwo') for (const x of picks) marks[x] = !result ? 'pick' : result.ok ? 'right' : 'wrong';

  const fen = q.item ? (drill === 'twobytwo' && result ? q.item.fens![3]! : q.item.fen) : drill === 'knight' ? knightFen(q.square!) : drill === 'colour' ? START_FEN : EMPTY;
  const task =
    drill === 'find' ? (
      <>
        Click <b className="vision-square">{q.square}</b>
      </>
    ) : drill === 'name' ? (
      'Which square is lit?'
    ) : drill === 'colour' ? (
      <>
        Is <b className="vision-square">{q.square}</b> light or dark?
      </>
    ) : drill === 'knight' ? (
      <>
        A knight on <b className="vision-square">{q.square}</b>: click every square it can jump to.
      </>
    ) : drill === 'unguarded' ? (
      `Click every ${q.item!.you === 'white' ? 'black' : 'white'} piece that nothing protects. Pawns and the king do not count.`
    ) : null;

  return (
    <>
      <section className="stage">
        <div className="board-stack">
          <div className="board-pair">
            {drill === 'colour' ? (
              <div className="vision-blind" aria-hidden="true">
                <span>{q.square}</span>
              </div>
            ) : (
              <SquareBoard s={s} fen={fen} orientation={orientation} marks={marks} named={drill !== 'find' && drill !== 'name'} coordinates={!!q.item && setting(s, 'display.coordinates', true)} disabled={!!result || drill === 'name'} onSquare={onSquare} />
            )}
          </div>
        </div>
      </section>
      <aside className="pane pane-right play-side puzzle-side">
        <section className="pane-section eg-side">
          <p className="muted eg-where">
            {def.name} · {n + 1} of {length}
          </p>
          {task && <p className="puzzle-task">{task}</p>}
          {drill === 'twobytwo' && (
            <div className="two-by-two">
              <p className="puzzle-task">
                {result ? 'The moves were:' : 'Picture these two moves:'}{' '}
                <b>
                  <San san={q.item!.line![0]!} by={q.item!.you} figurine={setting(s, 'display.notation', 'figurine') === 'figurine'} />{' '}
                  <San san={q.item!.line![1]!} by={q.item!.you === 'white' ? 'black' : 'white'} figurine={setting(s, 'display.notation', 'figurine') === 'figurine'} />
                  {result && (
                    <>
                      {' '}
                      <San san={q.item!.mate!} by={q.item!.you} figurine={setting(s, 'display.notation', 'figurine') === 'figurine'} />
                    </>
                  )}
                </b>
              </p>
              {!result && <p className="muted">Then play the checkmate: click the square the piece would stand on, and the square it goes to. The board does not move.</p>}
            </div>
          )}
          {drill === 'name' && (
            <div className="vision-choices" role="group" aria-label="The square's name">
              {q.choices!.map((c) => (
                <button key={c} className={`btn${result ? (c === q.square ? ' right' : c === result.chose ? ' wrong' : '') : ''}`} disabled={!!result} onClick={() => choose(c)}>
                  {c}
                </button>
              ))}
            </div>
          )}
          {drill === 'colour' && (
            <div className="vision-choices two" role="group" aria-label="The square's colour">
              {(['light', 'dark'] as const).map((c) => (
                <button key={c} className={`btn${result ? (q.answer.includes(c) ? ' right' : c === result.chose ? ' wrong' : '') : ''}`} disabled={!!result} onClick={() => choose(c)}>
                  {c === 'light' ? 'Light' : 'Dark'}
                </button>
              ))}
            </div>
          )}
          <div className={`puzzle-says${result ? (result.ok ? ' good' : ' wrong') : ''}`} aria-live="polite">
            {!result
              ? quick
                ? 'As quick as you can be sure.'
                : 'Take your time.'
              : result.ok
                ? `Right.${result.said ? ` ${result.said}` : ''}`
                : (result.said ?? (drill === 'find' ? `That was ${result.chose}. ${q.square} is the green one.` : drill === 'name' || drill === 'colour' ? `It is ${q.answer[0]}.` : `Not quite: ${q.answer.join(', ')}.`))}
          </div>
          <p className="vision-score" aria-label="So far">
            <span className="good">
              <Check size={14} strokeWidth={2.4} aria-hidden="true" /> {right.current}
            </span>
            <span className="bad">
              <X size={14} strokeWidth={2.4} aria-hidden="true" /> {n + (result ? 1 : 0) - right.current}
            </span>
          </p>
          <div className="play-actions puzzle-actions">
            {!quick && !result && drill !== 'twobytwo' && (
              <button className="btn primary" disabled={!picks.length} onClick={check}>
                Check
              </button>
            )}
            {!quick && !result && drill === 'twobytwo' && (
              <button className="btn" onClick={() => (setPicks([]), settle(false, { said: 'Here is the position after all three moves.' }))}>
                Show me
              </button>
            )}
            {!quick && result && (
              <button className="btn primary" autoFocus onClick={next}>
                {n + 1 >= length ? 'Finish' : 'Next'}
              </button>
            )}
            <button className="btn" onClick={() => send({ type: 'vision', action: 'close' })}>
              Stop
            </button>
          </div>
        </section>
      </aside>
    </>
  );
}

/** A lone white knight on this square. */
function knightFen(square: string): string {
  const file = 'abcdefgh'.indexOf(square[0]!);
  const row = `${file || ''}N${7 - file || ''}`;
  const rows = Array.from({ length: 8 }, (_, i) => (8 - i === Number(square[1]) ? row : '8'));
  return `${rows.join('/')} w - - 0 1`;
}

/** The drills to choose from, with the owner's best round of each. */
export function VisionList({ v, on, onStart }: { v: VisionView; on?: VisionDrill; onStart: (d: VisionDrill) => void }) {
  return (
    <ul className="lesson-list">
      {VISION_DRILLS.map((d) => {
        const h = v.history.find((x) => x.drill === d.id);
        const early = d.from !== undefined && v.level < d.from;
        return (
          <li key={d.id}>
            <button className={`eg-pick${on === d.id ? ' on' : ''}`} onClick={() => onStart(d.id)} title={`${d.about}${early ? ` It is best from a puzzle level of about ${d.from}; yours is ${v.level}. You can try it any time.` : ''}`}>
              <span className="eg-pick-name">{d.name}</span>
              <span className="muted eg-goal">{h?.best ? `${h.best.right}/${h.best.asked}` : early ? `from ${d.from}` : ''}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The round just played, beside the best one. */
export function VisionResultCard({ v, drill }: { v: VisionView; drill: VisionDrill }) {
  const def = VISION_DRILLS.find((d) => d.id === drill)!;
  const h = v.history.find((x) => x.drill === drill);
  if (!h?.last) return null;
  const isBest = h.best!.right === h.last.right && h.best!.asked === h.last.asked && h.best!.ms === h.last.ms;
  return (
    <div className="puzzle-says good" aria-live="polite">
      {def.name}: {h.last.right} of {h.last.asked}, {seconds(h.last.ms / h.last.asked)} each.{' '}
      {h.rounds === 1 ? 'Your first round.' : isBest ? 'Your best round so far.' : `Your best: ${h.best!.right} of ${h.best!.asked}, ${seconds(h.best!.ms / h.best!.asked)} each.`}
    </div>
  );
}
