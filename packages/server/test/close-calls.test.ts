import { describe, expect, it } from 'vitest';
import { START_FEN, type RepLine } from '@chess-coach/core';
import { Db } from '../src/db.ts';
import type { EngineService } from '../src/engine/service.ts';
import { LichessExplorer, type ExplorerQuery } from '../src/explorer.ts';
import type { Http } from '../src/importers.ts';
import { RepertoireService, type RepertoireOptions } from '../src/repertoire.ts';

// TRACKER D114: V2's close calls (a longer search decides a drop near the limit), and the explorer
// asked for every move (1.e4 c5 2.Bc4 was the masters' thirteenth, and read as never played).

/** A stand-in engine: 1.e4 is best (+0.50); my move 1.b3 scores what `score` says at that node budget. */
function fakeEngine(score: (nodes: number) => number) {
  const asked: number[] = [];
  const engine = {
    signature: 'fake',
    stats: { searches: 0, cacheHits: 0, nodes: 0 },
    analyse: async (q: { fen: string; nodes: number; searchmoves?: string[] }) => {
      if (!q.searchmoves) asked.push(q.nodes);
      const uci = q.searchmoves?.[0] ?? 'e2e4';
      return { fen: q.fen, lines: [{ rank: 1, pv: [uci], score: { cp: q.searchmoves ? score(q.nodes) : 50 } }], nodes: q.nodes, depth: 20, ms: 1, cached: false };
    },
  };
  return { engine: engine as unknown as EngineService, asked };
}

async function v2(score: (nodes: number) => number, over: Partial<RepertoireOptions> = {}) {
  const db = new Db(':memory:');
  const { engine, asked } = fakeEngine(score);
  const options: RepertoireOptions = { nodes: 1_000, secondNodes: 2_000, closeNodes: 10_000, closeMargin: 1.5, maxDrop: 4, minCovered: 85, flagShare: 5, depthMoves: 4, autoApprove: false, ...over };
  const service = new RepertoireService({ db, engine, replies: async () => null, options: () => options, dataDir: '.', dbFile: ':memory:' });
  const report = await service.importPgn('1. b3 *', { name: 't', colour: 'white', source: 'imported:test', licence: 'project', level: '400–700' });
  const gate = db.repertoireItems<RepLine>(report.id)[0]!.gates.find((g) => g.gate === 'V2')!;
  db.close();
  return { gate, asked };
}

describe('gate V2: a close call is decided by a longer search', () => {
  it('just under the limit in the short search, over it in the long one: fails, and says which search', async () => {
    // +0.50 → +0.10 is 3.6 points; +0.50 → −0.10 is 5.5
    const r = await v2((nodes) => (nodes === 10_000 ? -10 : 10));
    expect(r.gate.result).toBe('fail');
    expect(r.gate.detail).toMatch(/10,000 nodes/);
    expect(r.asked).toContain(10_000);
  });

  it('just over it in the short search, under it in the long one: passes', async () => {
    const r = await v2((nodes) => (nodes === 10_000 ? 30 : 0));
    expect(r.gate.result).toBe('pass');
  });

  it('far from the limit, or with the setting off, no longer search is made', async () => {
    expect((await v2(() => 40)).asked).not.toContain(10_000);
    expect((await v2(() => -80)).asked).not.toContain(10_000);
    const off = await v2((nodes) => (nodes === 10_000 ? -10 : 10), { closeNodes: 0 });
    expect(off.gate.result).toBe('pass');
    expect(off.asked).not.toContain(10_000);
  });
});

describe('the explorer is asked for every move', () => {
  const masters: ExplorerQuery = { db: 'masters', fen: START_FEN, ratings: [], speeds: [] };
  const row = (i: number) => ({ uci: 'e2e4', san: 'e4', white: 100 - i, draws: 0, black: 0 });
  const answer = (n: number) => ({ white: 5000, draws: 0, black: 0, moves: Array.from({ length: n }, (_, i) => row(i)) });

  it('a kept answer cut at 12 moves does for the page, but a repertoire asks for it again, once', async () => {
    const db = new Db(':memory:');
    let site = answer(20);
    let calls = 0;
    const http: Http = async (url) => {
      calls++;
      expect(new URL(url).searchParams.get('moves')).toBe('60');
      return { status: 200, header: () => null, text: async () => JSON.stringify(site) };
    };
    const ex = new LichessExplorer({ db, http, token: () => 't', gapMs: 0 });
    // kept from before: twelve moves, the number asked for then
    db.cacheSet('explorer_cache', 'masters|rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -', JSON.stringify(answer(12)));
    expect((await ex.ask(masters)).ok && calls).toBe(0);
    const whole = await ex.ask(masters, { batch: true });
    expect(whole.ok && whole.raw.moves.length).toBe(20);
    expect(calls).toBe(1);
    await ex.ask(masters, { batch: true });
    expect(calls).toBe(1);
    // fewer than twelve was everything there is
    site = answer(1);
    db.cacheSet('explorer_cache', 'masters|rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -', JSON.stringify(answer(11)));
    const short = await ex.ask(masters, { batch: true });
    expect(short.ok && short.raw.moves.length).toBe(11);
    expect(calls).toBe(1);
    db.close();
  });

  it('when Lichess cannot be asked, a cut answer is no answer for a repertoire', async () => {
    const db = new Db(':memory:');
    db.cacheSet('explorer_cache', 'masters|rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -', JSON.stringify(answer(12)));
    const ex = new LichessExplorer({ db, http: async () => ({ status: 503, header: () => null, text: async () => '' }), token: () => 't', gapMs: 0 });
    expect(await ex.ask(masters, { batch: true })).toEqual({ ok: false, why: 'unavailable' });
    expect((await ex.ask(masters)).ok).toBe(true);
    db.close();
  });
});
