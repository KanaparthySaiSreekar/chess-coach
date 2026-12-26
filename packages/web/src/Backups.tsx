// The backups in the settings window (PLAN WP 12.2): make one, look into one, restore it at the next start.

import { useEffect } from 'react';
import { Archive } from 'lucide-react';
import type { BackupFile } from '@chess-coach/core';
import { send, useStore } from './store.ts';

const size = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const KIND: Record<BackupFile['kind'], string> = { mine: '', auto: 'made on its own', before: 'what was there before a restore' };

export function Backups() {
  const v = useStore().backups;
  useEffect(() => send({ type: 'backup', action: 'list' }), []);
  if (!v) return null;
  return (
    <div className="backups">
      {v.restored && (
        <p className={v.restored.ok ? 'backup-note' : 'backup-note error-text'} role="status">
          {v.restored.text}
        </p>
      )}
      {v.pending && (
        <div className="backup-note" role="status">
          <p>
            <b>{v.pending}</b> is restored when the server starts again: close it (Ctrl+C in its window) and start it. What you have now is copied first.
          </p>
          <button className="btn small" onClick={() => send({ type: 'backup', action: 'cancel' })}>
            Do not restore it
          </button>
        </div>
      )}
      <div className="backup-head">
        <button className="btn" onClick={() => send({ type: 'backup', action: 'make' })}>
          <Archive size={15} strokeWidth={2} aria-hidden="true" />
          Back up now
        </button>
        <p className="muted">
          Your games, answers, repertoires, notes and settings, in <span className="backup-path">{v.dir}</span>. Copy one to a USB stick now and then; a backup put in that folder shows up here. The Lichess token and the downloaded puzzles are not in it.
        </p>
      </div>
      {v.files.length > 0 && (
        <ul className="backup-list">
          {v.files.map((f) => (
            <li key={f.name}>
              <div className="backup-row">
                <span>
                  {when(f.at)} <span className="muted">{[size(f.bytes), KIND[f.kind]].filter(Boolean).join(', ')}</span>
                  <span className="backup-name">{f.name}</span>
                </span>
                {v.look?.name !== f.name && v.pending !== f.name && (
                  <button className="btn small" onClick={() => send({ type: 'backup', action: 'look', name: f.name })} aria-label={`Restore the backup of ${when(f.at)}`}>
                    Restore…
                  </button>
                )}
              </div>
              {v.look?.name === f.name && (
                <div className="backup-look">
                  <p>
                    It has {count(v.look.games, 'game', 'games')} and {count(v.look.answers, 'answer', 'answers')}
                    {v.look.lastDay ? `, up to ${day(v.look.lastDay)}` : ''}. Restoring puts it in place of everything you have now, when the server starts again. What you have now is copied first, so you can go back.
                  </p>
                  <button className="btn small primary" onClick={() => send({ type: 'backup', action: 'restore', name: f.name })}>
                    Restore at the next start
                  </button>
                  <button className="link" onClick={() => send({ type: 'backup', action: 'cancel' })}>
                    Cancel
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
