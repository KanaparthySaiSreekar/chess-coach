// "Play from here" (feature F11): any position on the analysis board, or the one before a key moment,
// played on against a bot or the coach. The server takes the position and the moves that led to it
// from its own board, and refuses one the owner is still playing on a site.

import { useState } from 'react';
import type { Color } from '@chess-coach/core';
import { send, type Store } from './store.ts';
import { Segmented, Sheet } from './ui.tsx';

const COACH = 'coach';

export function PlayFromDialog({ s, node, onClose }: { s: Store; node: string; onClose: () => void }) {
  const st = s.state;
  const at = st?.tree.nodes[node];
  const bots = s.bots;
  const toMove: Color = at?.fen.split(' ')[1] === 'b' ? 'black' : 'white';
  // the owner's side in one of their games; on any other board, the side whose turn it is
  const [side, setSide] = useState<Color>(st?.game?.you ?? toMove);
  const [picked, setPicked] = useState<string>(bots?.suggested || COACH);
  if (!st || !at || !bots) return null;
  const playing = s.game?.status === 'playing';
  const bands = [...new Set(bots.bots.map((b) => b.band))];

  const go = () => {
    send(picked === COACH ? { type: 'game', action: 'coach', color: side, from: node } : { type: 'game', action: 'start', bot: picked, color: side, from: node });
    onClose();
  };

  return (
    <Sheet label="Play from here" onClose={onClose} className="narrow">
      <h2>Play from here</h2>
      {playing ? (
        <>
          <p className="muted">You have a game in progress on the Play tab. Finish it or resign first.</p>
          <div className="modal-actions">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn primary"
              onClick={() => {
                send({ type: 'mode', mode: 'play' });
                onClose();
              }}
            >
              Open my game
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">
            {toMove === 'white' ? 'White' : 'Black'} to move. There is no clock, and the result does not count towards your level.
          </p>
          <div className="field">
            <span className="field-label">You play</span>
            <Segmented
              label="Your colour"
              value={side}
              onChange={setSide}
              options={[
                { value: 'white', label: 'White' },
                { value: 'black', label: 'Black' },
              ]}
            />
          </div>
          <label className="practice-field">
            <span className="field-label">Against</span>
            <select value={picked} onChange={(e) => setPicked(e.target.value)}>
              {bots.coach && <option value={COACH}>The coach (teaches you while you play)</option>}
              {bands.map((band) => (
                <optgroup key={band} label={band}>
                  {bots.bots
                    .filter((b) => b.band === band)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.elo}){b.id === bots.suggested ? ', suggested' : ''}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="modal-actions">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={go}>
              Play
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
