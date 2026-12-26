// "Make a video of this game" (feature I21): what it shows, then the video itself, made in this
// browser, looked at here and saved. The choices are settings, so they are the same next time; the
// part of the game is chosen each time.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Square } from 'lucide-react';
import { hasHighlights, lengthText, pictureName, videoGame, videoLength, videoShots, type VideoMoves, type VideoPace } from '@chess-coach/core';
import { send, setting, type Store } from './store.ts';
import { Segmented, Sheet } from './ui.tsx';
import type { VideoFile, VideoSound } from './video.ts';

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
const keep = (key: string, value: string | boolean) => send({ type: 'setting', key, value });

export function VideoDialog({ s, onClose }: { s: Store; onClose: () => void }) {
  // the game as it was when the dialog opened: stepping through it, or an engine answer, changes nothing here
  const [game] = useState(() => {
    const st = s.state!;
    const review = s.review && s.review.gameId === st.game?.id && s.review.status === 'done' ? s.review : null;
    return videoGame(st.tree, { white: st.game!.white, black: st.game!.black, result: st.game!.result, you: st.game!.you, moments: review ? review.moments.map((m) => m.ply) : [] });
  });
  const [orientation] = useState(s.state!.orientation);
  const last = game.moves.length;
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(last);
  const [part, setPart] = useState<number | null>(null);
  const [file, setFile] = useState<(VideoFile & { name: string }) | null>(null);
  const [problem, setProblem] = useState('');
  const stop = useRef<AbortController | null>(null);

  const labelled = game.moves.some((m) => m.label);
  const picks = hasHighlights(game);
  const moves: VideoMoves = picks ? setting<VideoMoves>(s, 'video.moves', 'all') : 'all';
  const pace = setting<VideoPace>(s, 'video.pace', 'normal');
  const sound = setting<VideoSound>(s, 'video.sound', 'music');
  const labels = labelled && setting(s, 'video.labels', true);
  const names = setting(s, 'video.names', true);
  const shots = useMemo(() => videoShots(game, { moves, pace, from, to, labels, names }), [game, moves, pace, from, to, labels, names]);

  const url = useMemo(() => (file ? URL.createObjectURL(file.blob) : ''), [file]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  // closing the dialog stops the work
  useEffect(() => () => stop.current?.abort(), []);

  const make = async () => {
    const control = new AbortController();
    stop.current = control;
    setProblem('');
    setPart(0);
    try {
      const { makeVideo } = await import('./video.ts');
      const made = await makeVideo(
        game,
        { moves, pace, from, to, labels, names, sound, orientation, bar: setting(s, 'display.evalBar', true), coordinates: setting(s, 'display.coordinates', true), bentKnightArrows: setting(s, 'display.knightArrows', 'bent') === 'bent', labelIcons: setting<string>(s, 'display.labelIcons', 'raised') === 'flat' ? 'flat' : 'raised', labelSquares: setting(s, 'display.labelSquares', true) },
        (p) => stop.current === control && setPart(p),
        control.signal,
      );
      if (stop.current === control) setFile({ ...made, name: pictureName(new Date()).replace('chess-board', 'chess-game').replace('png', made.extension) });
    } catch (e) {
      if (!control.signal.aborted) setProblem(`The video could not be made: ${why(e)}.`);
    } finally {
      if (stop.current === control) {
        stop.current = null;
        setPart(null);
      }
    }
  };

  /** Stopped: back to the choices at once; what was being drawn ends by itself. */
  const halt = () => {
    stop.current?.abort();
    stop.current = null;
    setPart(null);
  };

  const at = (ply: number) => `${game.moves[ply - 1]!.number} ${game.moves[ply - 1]!.san}`;
  const moveList = game.moves.map((m) => (
    <option key={m.ply} value={m.ply}>
      {at(m.ply)}
    </option>
  ));

  return (
    <Sheet label="Make a video of this game" onClose={onClose} className="narrow video-sheet">
      <h2>Make a video of this game</h2>
      {file ? (
        <>
          <video className="video-result" src={url} controls autoPlay={false} aria-label="The video" />
          <p className="muted">
            {lengthText(file.seconds)} long, {Math.max(0.1, file.blob.size / 1e6).toFixed(1)} MB. It is on this computer only until you share it.
            {sound !== 'off' && !file.sound && ' This browser could not add the sound.'}
          </p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setFile(null)}>
              Change it
            </button>
            <a className="btn primary" href={url} download={file.name}>
              <Download size={16} strokeWidth={1.9} aria-hidden="true" />
              Save the video
            </a>
          </div>
        </>
      ) : part !== null ? (
        <>
          <p className="muted" role="status">
            Making the video: {Math.round(part * 100)}%
          </p>
          <progress className="video-progress" max={1} value={part} aria-label="Making the video" />
          <div className="modal-actions">
            <button className="btn" onClick={halt}>
              <Square size={14} strokeWidth={2} aria-hidden="true" />
              Stop
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="field">
            <span className="field-label">It shows</span>
            <Segmented
              className="wide"
              label="Which moves"
              value={moves}
              onChange={(v) => keep('video.moves', v)}
              options={[
                { value: 'all', label: 'Every move' },
                { value: 'highlights', label: 'The highlights', disabled: !picks },
              ]}
            />
          </div>
          {!picks && <p className="muted video-note">There are no highlights to pick from: the engine has not gone through this game yet, or found nothing that stands out.</p>}
          <div className="video-range">
            <label className="practice-field">
              <span className="field-label">From</span>
              <select
                value={from}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setFrom(n);
                  if (to < n) setTo(n);
                }}
              >
                {moveList}
              </select>
            </label>
            <label className="practice-field">
              <span className="field-label">To</span>
              <select
                value={to}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setTo(n);
                  if (from > n) setFrom(n);
                }}
              >
                {moveList}
              </select>
            </label>
          </div>
          <div className="field">
            <span className="field-label">Speed</span>
            <Segmented
              className="wide"
              label="Speed"
              value={pace}
              onChange={(v) => keep('video.pace', v)}
              options={[
                { value: 'slow', label: 'Slow' },
                { value: 'normal', label: 'Normal' },
                { value: 'fast', label: 'Fast' },
              ]}
            />
          </div>
          <div className="field">
            <span className="field-label">Sound</span>
            <Segmented
              className="wide"
              label="Sound"
              value={sound}
              onChange={(v) => keep('video.sound', v)}
              options={[
                { value: 'music', label: 'Music' },
                { value: 'moves', label: 'Moves only' },
                { value: 'off', label: 'None' },
              ]}
            />
          </div>
          <label className="check">
            <input type="checkbox" checked={labels} disabled={!labelled} onChange={(e) => keep('video.labels', e.target.checked)} />
            <span>Move labels, reasons and better moves{!labelled && <span className="muted"> (the engine has not gone through this game)</span>}</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={names} onChange={(e) => keep('video.names', e.target.checked)} />
            <span>The players' names</span>
          </label>
          {problem && <p className="error">{problem}</p>}
          <div className="modal-actions">
            <span className="muted video-length">About {lengthText(videoLength(shots))} long</span>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void make()}>
              Make the video
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
