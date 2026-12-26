// The tablebase lookup beside the analysis board (I8, PLAN WP 9.3): with five pieces or fewer, every
// move with its exact result, the winning ones first. A move is played on the board by a click.

import type { TablebaseResult, TablebaseView } from '@chess-coach/core';
import { San } from './San.tsx';
import { send } from './store.ts';

const PROMOTION: Record<string, 'queen' | 'rook' | 'bishop' | 'knight' | undefined> = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
const GROUPS: { result: TablebaseResult; label: string }[] = [
  { result: 'win', label: 'Win' },
  { result: 'draw', label: 'Draw' },
  { result: 'loss', label: 'Lose' },
];

export function TablebasePane({ view, fen, figurine }: { view: TablebaseView; fen: string; figurine: boolean }) {
  const table = view.fen === fen ? view.table : undefined;
  const side = table?.turn === 'black' ? 'Black' : 'White';
  return (
    <section className="pane-section tablebase" aria-label="Tablebase">
      <header className="pane-head">
        <h2>Tablebase</h2>
        <button className="link" onClick={() => send({ type: 'setting', key: 'tablebase.show', value: false })}>
          Hide
        </button>
      </header>
      {table ? (
        <>
          <p className="ex-about">
            {side} to move: {table.result === 'win' ? 'a win' : table.result === 'draw' ? 'a draw' : 'lost'} with best play. Known exactly, not estimated.
          </p>
          <dl className="tb-moves">
            {GROUPS.map(({ result, label }) => {
              const moves = table.moves.filter((m) => m.result === result);
              return moves.length === 0 ? null : (
                <div key={result} className={`tb-group ${result}`}>
                  <dt>{label}</dt>
                  <dd>
                    {moves.map((m) => (
                      <button key={m.uci} className="tb-move" title={`Play ${m.san} on the board${m.ends === 'stalemate' ? ' (stalemate)' : ''}`} onClick={() => send({ type: 'move', from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: PROMOTION[m.uci[4] ?? ''] })}>
                        <San san={m.san} by={table.turn} figurine={figurine} />
                        {m.ends === 'stalemate' && <span className="muted"> stalemate</span>}
                      </button>
                    ))}
                  </dd>
                </div>
              );
            })}
          </dl>
        </>
      ) : (
        <p className="muted ex-note">{view.fen !== fen || view.state === 'loading' ? 'Looking it up…' : view.note}</p>
      )}
    </section>
  );
}
