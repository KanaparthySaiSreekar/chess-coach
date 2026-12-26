// The tablebase lookup (feature I8; PLAN WP 9.3): with five pieces or fewer the result of every move is
// known exactly. One search that lists every move reads them all from the tablebases at its root
// (checked 2026-12-22 against a search of each move by itself: 488 of 488 moves the same). Code sorts
// them into the ones that win, draw and lose; nothing here is an estimate, and a position whose moves
// are not all known exactly has no table at all.

import { describeMove, legalMoves, mustPosition, parsePosition, uciToMove, type Color } from './chess.ts';
import { tablebaseResult, type EngineEval } from './facts.ts';

/** the installed tablebases go up to five pieces, the kings counted */
export const TABLEBASE_PIECES = 5;

export type TablebaseResult = 'win' | 'draw' | 'loss';
/** `ends`: the move ends the game by itself */
export type TablebaseMove = { uci: string; san: string; result: TablebaseResult; ends?: 'mate' | 'stalemate' };
export type TablebaseTable = { turn: Color; result: TablebaseResult; moves: TablebaseMove[] };

/** Can the tablebases answer this position? Few enough pieces, no castling left (they don't know it), and the game not over. */
export function tablebaseCovers(fen: string): boolean {
  const pos = parsePosition(fen);
  return !!pos && pos.board.occupied.size() <= TABLEBASE_PIECES && pos.castles.castlingRights.isEmpty() && !pos.isEnd();
}

/** The same position with the fifty-move count at nothing: the count is not part of what is looked up. */
export function withoutClock(fen: string): string {
  const f = fen.split(' ');
  return [...f.slice(0, 4), '0', f[5] ?? '1'].join(' ');
}

const ORDER: Record<TablebaseResult, number> = { win: 0, draw: 1, loss: 2 };

/** Every legal move with its exact result for the side to move; null when any of them is not known exactly. */
export function tablebaseTable(fen: string, ev: Pick<EngineEval, 'lines' | 'tbhits'>): TablebaseTable | null {
  if (!tablebaseCovers(fen)) return null;
  const pos = mustPosition(fen);
  const known = new Map<string, TablebaseResult>();
  for (const line of ev.lines) {
    const r = line.pv[0] ? tablebaseResult(fen, { fen, lines: [line], tbhits: ev.tbhits } as EngineEval) : null;
    if (r) known.set(line.pv[0]!, r);
  }
  const moves: TablebaseMove[] = [];
  for (const m of legalMoves(pos)) {
    const result = known.get(m.uci);
    if (!result) return null;
    const after = mustPosition(describeMove(pos, uciToMove(pos, m.uci)!).fenAfter);
    moves.push({ uci: m.uci, san: m.san, result, ...(after.isCheckmate() ? { ends: 'mate' as const } : after.isStalemate() ? { ends: 'stalemate' as const } : {}) });
  }
  if (moves.length === 0) return null;
  // the best first; mate before the other wins, then by name so the list does not jump about
  moves.sort((a, b) => ORDER[a.result] - ORDER[b.result] || Number(b.ends === 'mate') - Number(a.ends === 'mate') || a.san.localeCompare(b.san));
  return { turn: pos.turn, result: moves[0]!.result, moves };
}
