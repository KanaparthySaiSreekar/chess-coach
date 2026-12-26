// "Play" (features A5, F4, F9, F10): the coach, the roster of human-like opponents, and the game itself.
// Against a bot nothing from the engine is on the screen and the coach is quiet:
// the owner thinks for themselves. Against the coach it teaches beside the board (F10). Afterwards the game goes to the analysis board in one click.

import { useEffect, useState } from 'react';
import { Flag, Handshake, Microscope, Plus, Repeat2, Undo2 } from 'lucide-react';
import { TIME_CONTROLS, clockLeft, clockText, type BotView, type BotsView, type Color, type GameClock, type GameView } from '@chess-coach/core';
import { Board } from './Board.tsx';
import { MoveList } from './MoveList.tsx';
import { PieceBox } from './San.tsx';
import { playTick, send, setting, toast, useStore, type Store } from './store.ts';
import { Message } from './CoachPanel.tsx';
import { Mark, Segmented, Transport } from './ui.tsx';
import { BoardCoach, CoachSwitch } from './OpeningCoach.tsx';
import { ownerTyped } from './audio.ts';
import { MaterialStrip } from './Material.tsx';

type Side = 'white' | 'black' | 'random';
const OUTCOME: Record<string, string> = { win: 'Won', loss: 'Lost', draw: 'Drew' };

function mainEnd(game: GameView): string {
  let cur = game.tree.nodes[game.tree.root]!;
  while (cur.children.length) cur = game.tree.nodes[cur.children[0]!]!;
  return cur.id;
}

/** How a game played on from a position (F11) says where it began: "12...Nf6", or nothing for a set-up position. */
function startMove(game: GameView): string | null {
  let node = game.tree.nodes[game.tree.root]!;
  let before = node;
  for (let i = 0; i < (game.from?.ply ?? 0); i++) {
    before = node;
    const next = node.children[0] && game.tree.nodes[node.children[0]];
    if (!next) return null;
    node = next;
  }
  if (!node.san) return null;
  const [, turn, , , , number] = before.fen.split(' ');
  return `${number}${turn === 'b' ? '...' : '.'} ${node.san}`;
}

/** Moves made in this game itself: what can be taken back. */
const movesMade = (game: GameView) => Object.keys(game.tree.nodes).length - 1 - (game.from?.ply ?? 0);

/** The opponent's face: a pawn on a light square. */
function BotFace() {
  return (
    <span className="bot-avatar" aria-hidden="true">
      <PieceBox className="mark-piece" role="pawn" color="black" />
    </span>
  );
}

/** The setup choice that is the coach itself (F10), beside the bots and the mini-games. */
const COACH = 'coach';

function Picker({ bots, picked, onPick }: { bots: BotsView; picked: string; onPick: (id: string) => void }) {
  const bands = [...new Set(bots.bots.map((b) => b.band))];
  return (
    <section className="pane-section grow bots">
      <header className="pane-head">
        <h2>Choose an opponent</h2>
      </header>
      <div className="bots-scroll">
        {bots.coach && (
          <button className={`mini coach-pick${picked === COACH ? ' picked' : ''}`} aria-pressed={picked === COACH} onClick={() => onPick(COACH)}>
            <span className="bot-name">The coach</span>
            <span className="muted">Teaches you while you play; chat any time</span>
          </button>
        )}
        {bands.map((band) => (
          <div key={band} className="bot-band">
            <h3 className="bot-band-name">{band}</h3>
            <div className="bot-grid">
              {bots.bots
                .filter((b) => b.band === band)
                .map((b) => (
                  <button key={b.id} className={`bot${picked === b.id ? ' picked' : ''}`} onClick={() => onPick(b.id)} aria-pressed={picked === b.id} title={b.about}>
                    <span className="bot-name">{b.name}</span>
                    <span className="bot-elo">{b.elo}</span>
                    {bots.suggested === b.id && <span className="bot-suggested">For you</span>}
                  </button>
                ))}
            </div>
          </div>
        ))}
        {bots.minis.length > 0 && (
          <div className="bot-band">
            <h3 className="bot-band-name">Mini-games</h3>
            <div className="mini-list">
              {bots.minis.map((m) => (
                <button key={m.id} className={`mini${picked === `mini:${m.id}` ? ' picked' : ''}`} aria-pressed={picked === `mini:${m.id}`} onClick={() => onPick(`mini:${m.id}`)} title={m.about}>
                  <span className="bot-name">{m.name}</span>
                  <span className="muted">{m.idea}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/** A mini-game picked (F6): its idea, its goal, and the bot it is played against. */
function MiniSetup({ mini, bots }: { mini: BotsView['minis'][number]; bots: BotsView }) {
  const bot = bots.bots.find((b) => b.id === bots.suggested) ?? bots.bots[0];
  return (
    <aside className="pane pane-right play-side">
      <div className="bot-card">
        <div>
          <div className="bot-card-name">{mini.name}</div>
          <div className="muted">You play {mini.you === 'white' ? 'White' : 'Black'}</div>
        </div>
      </div>
      <p className="bot-about">{mini.about}</p>
      <p className="bot-why">
        <strong>Goal:</strong> {mini.goal} <span className="muted">The idea: {mini.idea.toLowerCase()}.</span>
      </p>
      {bot && (
        <button className="btn primary big" onClick={() => send({ type: 'game', action: 'mini', id: mini.id })}>
          Play it against {bot.name}
        </button>
      )}
    </aside>
  );
}

/** One side's clock, counting down on the page between the server's updates. */
function Clock({ clock, side, mine }: { clock: GameClock; side: Color; mine: boolean }) {
  const running = clock.running === side;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [running, clock.at]);
  const left = clockLeft(clock, side, running ? now : clock.at);
  return (
    <div className={`clock${running ? ' running' : ''}${left < 30_000 ? ' low' : ''}`} aria-label={`${mine ? 'Your' : 'Their'} time: ${clockText(left)}`}>
      {clockText(left)}
    </div>
  );
}

/** Which side the owner plays. */
function SideField({ side, setSide }: { side: Side; setSide: (s: Side) => void }) {
  return (
    <div className="field">
      <span className="field-label">You play</span>
      <Segmented
        label="Your colour"
        value={side}
        onChange={setSide}
        options={[
          { value: 'white', label: 'White' },
          { value: 'black', label: 'Black' },
          { value: 'random', label: 'Random' },
        ]}
      />
    </div>
  );
}

function ClockField({ control }: { control: { id: string } }) {
  return (
    <div className="field">
      <span className="field-label">Clock</span>
      <div className="chips time-controls" role="group" aria-label="Clock">
        {TIME_CONTROLS.map((t) => (
          <button key={t.id} className={`chip${t.id === control.id ? ' on' : ''}`} aria-pressed={t.id === control.id} onClick={() => send({ type: 'setting', key: 'play.timeControl', value: t.id })}>
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A game against the coach (F10): its strength, how much it talks, and Play. */
function CoachSetup({ s, bots, side, setSide, time }: { s: Store; bots: BotsView; side: Side; setSide: (x: Side) => void; time: string }) {
  const control = TIME_CONTROLS.find((t) => t.id === time) ?? TIME_CONTROLS[0]!;
  const level = setting(s, 'play.coachLevel', 'auto');
  const levels = s.settings.find((x) => x.key === 'play.coachLevel')?.options ?? ['auto'];
  return (
    <aside className="pane pane-right play-side">
      <div className="bot-card">
        <Mark className="avatar" />
        <div>
          <div className="bot-card-name">The coach</div>
          <div className="muted">Plays and teaches</div>
        </div>
      </div>
      <p className="bot-about">A full game with the coach on the other side. It talks you through it, you can ask anything in the chat, and the Hint button helps one step at a time.</p>
      <SideField side={side} setSide={setSide} />
      <label className="practice-field">
        <span className="field-label">How strong the coach plays</span>
        <select value={level} onChange={(e) => send({ type: 'setting', key: 'play.coachLevel', value: e.target.value })}>
          {levels.map((l) => (
            <option key={l} value={l}>
              {l === 'auto' ? `At my level${level === 'auto' && bots.coach ? ` (about ${bots.coach.elo})` : ''}` : `About ${l}`}
            </option>
          ))}
        </select>
      </label>
      <div className="practice-field">
        <span className="field-label">The coach speaks</span>
        <Segmented
          className="wide"
          label="When the coach speaks"
          value={setting(s, 'play.coachTalks', 'every_move')}
          onChange={(x) => send({ type: 'setting', key: 'play.coachTalks', value: x })}
          options={[
            { value: 'every_move', label: 'Every move' },
            { value: 'key_moments', label: 'Key moments' },
            { value: 'silent', label: 'When asked' },
          ]}
        />
      </div>
      <ClockField control={control} />
      <button className="btn primary big" onClick={() => send({ type: 'game', action: 'coach', color: side, time: control.time })}>
        Play the coach
      </button>
      {bots.state === 'starting' && <p className="play-note">Getting ready… (a few seconds, the first time)</p>}
      {bots.state === 'error' && <p className="play-note error">The coach cannot move yet: {bots.problem}</p>}
      <p className="play-foot muted">The moves come from Maia-3, which plays the way real people of that rating do, mistakes included. Every hint is checked by Stockfish. Help you take is counted.</p>
    </aside>
  );
}

function Setup({ bots, bot, side, setSide, time }: { bots: BotsView; bot: BotView | undefined; side: Side; setSide: (s: Side) => void; time: string }) {
  const control = TIME_CONTROLS.find((t) => t.id === time) ?? TIME_CONTROLS[0]!;
  return (
    <aside className="pane pane-right play-side">
      {bot ? (
        <>
          <div className="bot-card">
            <BotFace />
            <div>
              <div className="bot-card-name">{bot.name}</div>
              <div className="muted">
                Rated {bot.elo}, {bot.band.toLowerCase()}
              </div>
            </div>
          </div>
          <p className="bot-about">{bot.about}</p>
          {bots.suggested === bot.id && <p className="bot-why">Suggested from your results so far: two wins in three games move you up a step, three losses in a row move you down.</p>}
          <SideField side={side} setSide={setSide} />
          <ClockField control={control} />
          <button className="btn primary big" onClick={() => send({ type: 'game', action: 'start', bot: bot.id, color: side, time: control.time })}>
            Play {bot.name}
          </button>
        </>
      ) : (
        <p className="muted">The bot roster did not load (content/bots.json).</p>
      )}
      {bots.state === 'starting' && <p className="play-note">Waking the bots up… (a few seconds, the first time)</p>}
      {bots.state === 'error' && <p className="play-note error">The bots are not available: {bots.problem}</p>}
      {bots.record.length > 0 && (
        <div className="record">
          <h3>Your recent games</h3>
          <div className="group">
            {bots.record.map((r, i) => (
              <div key={i} className={`record-row ${r.outcome}`}>
                <span className="record-outcome">{OUTCOME[r.outcome]}</span>
                <span>
                  {r.name} <span className="muted">({r.elo})</span>
                </span>
                <span className="muted">{new Date(r.at).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="play-foot muted">
        The bots are Maia-3: each plays the moves real players of its rating play, mistakes included. Ratings are on Lichess's scale. How close the weakest bots are to a real beginner has not been measured yet.
      </p>
    </aside>
  );
}

/** The chat beside a game against the coach (F10): everything it said, the quick replies, and the box to type in. */
function GameChat({ s, game }: { s: Store; game: GameView }) {
  const playing = game.status === 'playing';
  const yourTurn = playing && !game.thinking;
  const help = (what: 'hint' | 'tell' | 'why') => {
    ownerTyped();
    send({ type: 'game', action: 'help', what });
  };
  const steps = game.help?.level ?? 0;
  const top = setting<'ladder' | 'never'>(s, 'play.coachAnswers', 'ladder') === 'never' ? 2 : 3;
  const chips = playing && (
    <div className="chips" role="group" aria-label="Quick replies">
      <button className="chip" disabled={!yourTurn || steps >= top} onClick={() => help('hint')} title="One step at a time: a question, then a nudge, then the move. Counted.">
        {steps ? 'Another hint' : 'Hint'}
      </button>
      {top === 3 && (
        <button className="chip" disabled={!yourTurn || steps >= 3} onClick={() => help('tell')} title="Show me the move and the reason. Counted.">
          Just tell me
        </button>
      )}
      <button className="chip" disabled={movesMade(game) < 1} onClick={() => help('why')} title="Why the coach's last move, and how yours was">
        Why?
      </button>
    </div>
  );
  return <BoardCoach s={s} shows="this game" thread={(m) => m.spar !== undefined && m.spar === game.gameNo} suggestions={playing ? ['What are you threatening?', 'What should I think about here?'] : []} chips={chips || undefined} />;
}

function GameSide({ s, game, atEnd }: { s: Store; game: GameView; atEnd: boolean }) {
  const [confirmResign, setConfirmResign] = useState(false);
  useEffect(() => setConfirmResign(false), [game.status]);
  const bot = game.bot!;
  const over = game.status === 'over';
  const won = over && game.result?.winner === game.you;
  const drew = over && !game.result?.winner;
  const them: Color = game.you === 'white' ? 'black' : 'white';
  return (
    <aside className={`pane pane-right play-side${game.coached ? ' coached' : ''}`}>
      <div className="bot-card">
        {game.coached ? <Mark className="avatar" /> : <BotFace />}
        <div>
          <div className="bot-card-name">{bot.name}</div>
          <div className="muted">
            {game.coached ? `About ${bot.elo}` : `Rated ${bot.elo}`}, plays {game.you === 'white' ? 'Black' : 'White'}
          </div>
        </div>
        {game.clock && <Clock clock={game.clock} side={them} mine={false} />}
      </div>
      {game.mini && (
        <p className="bot-why">
          <strong>{game.mini.name}.</strong> {game.mini.goal}
        </p>
      )}
      {game.from && <p className="bot-why">{startMove(game) ? `Played on from ${startMove(game)}. The moves before it are in the list.` : 'Played on from a position you set up.'}</p>}
      {game.clock && (
        <div className="your-clock">
          <span className="muted">Your time</span>
          <Clock clock={game.clock} side={game.you} mine />
        </div>
      )}

      {over ? (
        <div className={`game-result ${won ? 'won' : drew ? 'drew' : 'lost'}`} role="status">
          <strong>{won ? 'You won' : drew ? 'A draw' : 'You lost'}</strong>
          <span>{game.result?.text}</span>
        </div>
      ) : (
        <div className="game-status" role="status">
          {game.problem ? (
            <>
              <span className="error">{game.problem}</span>
              <button className="btn small" onClick={() => send({ type: 'game', action: 'retry' })}>
                Try again
              </button>
            </>
          ) : game.thinking ? (
            <span className="thinking-dots">
              {bot.name} is thinking <i />
              <i />
              <i />
            </span>
          ) : (
            <>
              <strong>Your move</strong>
              {game.prompt && <span className="routine-prompt">{game.prompt}</span>}
            </>
          )}
          {!atEnd && (
            <button className="link" onClick={() => send({ type: 'game', action: 'nav', to: 'end' })}>
              Back to the game
            </button>
          )}
        </div>
      )}

      {!game.coached && <SparCoach game={game} />}

      {!over && game.offer && !game.thinking && (
        <div className="undo-offer" role="status">
          <strong>That move {game.offer.what}.</strong>
          <p>{game.offer.question}</p>
          <div className="play-actions">
            <button className="btn primary" onClick={() => send({ type: 'game', action: 'take_offer' })}>
              <Undo2 size={15} strokeWidth={1.9} aria-hidden="true" />
              Take it back
            </button>
            <button className="btn" onClick={() => send({ type: 'game', action: 'play_on' })}>
              Play on
            </button>
          </div>
          <p className="muted">Taking it back counts like a hint.</p>
        </div>
      )}

      {over ? (
        <div className="play-actions">
          <button className="btn primary big" onClick={() => send({ type: 'game', action: 'analyse' })}>
            <Microscope size={17} strokeWidth={1.9} aria-hidden="true" />
            Review this game with the coach
          </button>
          {game.mini ? (
            <button className="btn" onClick={() => send({ type: 'game', action: 'mini', id: game.mini!.id, bot: bot.id })}>
              <Repeat2 size={15} strokeWidth={1.9} aria-hidden="true" />
              Play it again
            </button>
          ) : game.from ? (
            <>
              <button className="btn" onClick={() => send({ type: 'game', action: 'again' })} title="The same position, side and opponent">
                <Repeat2 size={15} strokeWidth={1.9} aria-hidden="true" />
                Try it again from there
              </button>
              <button className="btn" onClick={() => send({ type: 'mode', mode: 'analysis' })}>
                <Undo2 size={15} strokeWidth={1.9} aria-hidden="true" />
                Back to the analysis board
              </button>
            </>
          ) : (
            <button className="btn" onClick={() => send(game.coached ? { type: 'game', action: 'coach', color: game.you === 'white' ? 'black' : 'white', time: game.time ?? null } : { type: 'game', action: 'start', bot: bot.id, color: game.you === 'white' ? 'black' : 'white', time: game.time ?? null })}>
              <Repeat2 size={15} strokeWidth={1.9} aria-hidden="true" />
              Rematch (switch sides)
            </button>
          )}
          <button className="btn" onClick={() => send({ type: 'game', action: 'new' })}>
            <Plus size={15} strokeWidth={1.9} aria-hidden="true" />
            {game.coached ? 'Choose an opponent' : 'Choose another bot'}
          </button>
        </div>
      ) : (
        <div className="play-actions">
          <button className="btn" onClick={() => send({ type: 'game', action: 'takeback' })} disabled={movesMade(game) < 1} title="Take your last move back. Counted, so you can see how often you needed it.">
            <Undo2 size={15} strokeWidth={1.9} aria-hidden="true" />
            Take back{game.takebacks ? ` (${game.takebacks} used)` : ''}
          </button>
          <button className="btn" onClick={() => send({ type: 'game', action: 'draw' })} title="The bot accepts when it is not better; not in the first ten moves">
            <Handshake size={15} strokeWidth={1.9} aria-hidden="true" />
            Offer a draw
          </button>
          {confirmResign ? (
            <span className="confirm-inline">
              Resign?
              <button className="btn danger small" onClick={() => send({ type: 'game', action: 'resign' })}>
                Yes
              </button>
              <button className="btn small" onClick={() => setConfirmResign(false)}>
                No
              </button>
            </span>
          ) : (
            <button className="btn" onClick={() => setConfirmResign(true)}>
              <Flag size={15} strokeWidth={1.9} aria-hidden="true" />
              Resign
            </button>
          )}
        </div>
      )}

      {game.coached && <GameChat s={s} game={game} />}

      {!over && !game.coached && (
        <p className="play-note">
          While you play, the eval bar, the arrows, the move labels and the coach stay off: this is your thinking time. The one exception is the offer to take back a serious mistake, which you can switch off in Settings. Review the game afterwards and the coach goes through it with you.
        </p>
      )}
    </aside>
  );
}

/** The sparring coach beside the game (WP 7.7): its lines for this game, and the button to ask it. */
function SparCoach({ game }: { game: GameView }) {
  const s = useStore();
  const on = !!s.status && s.status.state !== 'off' && s.status.state !== 'error';
  if (game.gameNo === undefined) return null;
  // a finished game is gone through with the coach from its own button
  if (!on) return game.status === 'playing' ? <CoachSwitch s={s} /> : null;
  const messages = s.thread.filter((m) => m.spar === game.gameNo);
  const thinking = s.status?.state === 'thinking' || s.status?.state === 'retrying';
  const yourTurn = game.status === 'playing' && !game.thinking;
  return (
    <div className="drill-coach">
      <CoachSwitch s={s} />
      {messages.length > 0 && (
        <div className="drill-thread" aria-live="polite">
          {messages.slice(-3).map((m) => (
            <Message key={m.id} m={m} />
          ))}
        </div>
      )}
      {yourTurn && (
        <button className="btn" disabled={thinking} onClick={() => send({ type: 'game', action: 'ask_coach' })} title="The coach asks you a question about the routine; it counts like a hint">
          Ask the coach
        </button>
      )}
    </div>
  );
}

/** The whole "Play" screen: three panes, like the analysis board. */
export function PlayView({ s }: { s: Store }) {
  const game = s.game;
  const bots = s.bots;
  const [picked, setPicked] = useState<string>('');
  const [side, setSide] = useState<Side>('white');
  const suggested = bots?.suggested ?? '';
  const coach = !!bots?.coach;
  useEffect(() => {
    if (!picked && suggested) setPicked(coach ? COACH : suggested);
  }, [picked, suggested, coach]);

  // the arrow keys step through the game
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!game || game.status === 'idle') return;
      const to = e.key === 'ArrowLeft' ? 'prev' : e.key === 'ArrowRight' ? 'next' : e.key === 'ArrowUp' || e.key === 'Home' ? 'start' : e.key === 'ArrowDown' || e.key === 'End' ? 'end' : null;
      if (!to) return;
      send({ type: 'game', action: 'nav', to });
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [game?.status]);

  if (!game || !bots) return <main className="layout play" />;
  const idle = game.status === 'idle';
  const node = game.tree.nodes[game.focus]!;
  const end = mainEnd(game);
  const atEnd = game.focus === end;
  const turn = node.fen.split(' ')[1] === 'w' ? 'white' : 'black';
  const canMove = game.status === 'playing' && !game.thinking && atEnd && turn === game.you && !game.problem;
  // a move lined up while the other side thinks (I22); one on the board when a mistake is offered back is dropped
  const premove = setting(s, 'play.premoves', false) && game.status === 'playing' && atEnd && (canMove || game.thinking) ? { color: game.you, ply: movesMade(game), hold: !!game.offer } : undefined;
  const mini = picked.startsWith('mini:') ? bots.minis.find((m) => `mini:${m.id}` === picked) : undefined;
  const bot = bots.bots.find((b) => b.id === picked) ?? bots.bots.find((b) => b.id === suggested) ?? bots.bots[0];
  const figurine = setting(s, 'display.notation', 'figurine') === 'figurine';

  return (
    <main className="layout play">
      <aside className="pane pane-left">
        {idle ? (
          <Picker bots={bots} picked={mini || picked === COACH ? picked : (bot?.id ?? '')} onPick={setPicked} />
        ) : (
          <section className="pane-section grow">
            <header className="pane-head">
              <h2>Moves</h2>
            </header>
            <MoveList tree={game.tree} focus={game.focus} figurine={figurine} labels={false} onGoto={(id) => send({ type: 'game', action: 'nav', to: id })} empty={game.you === 'white' ? 'Your move: you are White.' : `${game.bot?.name ?? 'The bot'} moves first.`} />
          </section>
        )}
      </aside>

      <section className="stage">
        <div className="board-stack">
          {!idle && <MaterialStrip fen={node.fen} side={game.you === 'white' ? 'black' : 'white'} mode={setting(s, 'display.material', 'captured')} />}
          <div className="board-pair">
            <Board
              fen={idle && mini ? mini.fen : node.fen}
              orientation={idle && mini ? mini.you : idle && side === 'black' ? 'black' : idle ? 'white' : game.you}
              interactive={canMove}
              movable={game.you}
              lastMove={node.from && node.to ? [node.from, node.to] : undefined}
              // against the coach: the move it was asked to show (F10)
              coachShapes={canMove && game.help?.arrow ? [{ from: game.help.arrow[0], to: game.help.arrow[1], style: 'good' }] : []}
              bestArrows={[]}
              hoverSquares={[]}
              coordinates={setting(s, 'display.coordinates', true)}
              theme={setting(s, 'display.boardTheme', 'brown')}
              resync={s.resync}
              premove={premove}
              onPremoveDropped={(why) => toast('info', why === 'held' ? 'Your premove was dropped: first decide about your last move.' : 'Your premove was no longer legal, so it was dropped.')}
              onMove={(from, to, promotion) => {
                playTick();
                send({ type: 'game', action: 'move', from, to, promotion });
              }}
            />
          </div>
          {!idle && <MaterialStrip fen={node.fen} side={game.you} mode={setting(s, 'display.material', 'captured')} />}
          {!idle && (
            <div className="under-board">
              <Transport label="Step through the game" endName="Latest position" onStep={(to) => send({ type: 'game', action: 'nav', to })} />
              <div className="turn">
                <span className={`turn-dot ${turn}`} aria-hidden="true" />
                {game.status === 'over' ? 'Game over' : turn === game.you ? 'Your move' : `${game.bot?.name ?? 'The bot'} to move`}
                <span className="muted">(you are {game.you})</span>
              </div>
            </div>
          )}
        </div>
      </section>

      {!idle ? (
        <GameSide s={s} game={game} atEnd={atEnd} />
      ) : mini ? (
        <MiniSetup mini={mini} bots={bots} />
      ) : picked === COACH ? (
        <CoachSetup s={s} bots={bots} side={side} setSide={setSide} time={setting(s, 'play.timeControl', 'untimed')} />
      ) : (
        <Setup bots={bots} bot={bot} side={side} setSide={setSide} time={setting(s, 'play.timeControl', 'untimed')} />
      )}
    </main>
  );
}
