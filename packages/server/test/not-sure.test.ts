// "Not sure" instead of a shaky label (B11, WP 5.9): a whole game gone through with an engine that
// changes its mind when it looks deeper. No real engine: every answer is written by hand.

import { describe, expect, it } from 'vitest';
import { START_FEN, describeMove, mustPosition, parsePosition, playLine, positionKey, sanToMove, type Color, type EngineLine } from '@chess-coach/core';
import type { EngineService } from '../src/engine/service.ts';
import { FactService } from '../src/facts-service.ts';
import type { CloudSource } from '../src/lichess.ts';
import { GameAnalyser } from '../src/review.ts';

// 1.a3 is the close call: a mistake by the light search, an inaccuracy by the deeper one.
// 4.a4 leaves the queen on g4 to the bishop: the board shows it, whatever else is said.
const MOVES = ['a3', 'e5', 'e4', 'Nc6', 'Qg4', 'd5', 'a4', 'Bxg4'];
const line = playLine(START_FEN, MOVES);
if (!line.ok) throw new Error(`setup: ${line.move}`);
const FENS = line.fens; // FENS[i] is the position before MOVES[i]
const uciOf = (i: number) => {
  const pos = mustPosition(FENS[i]!);
  return describeMove(pos, sanToMove(pos, MOVES[i]!)!).uci;
};
const at = new Map(FENS.map((fen, i) => [positionKey(fen), i]));

/** `deep1` is what the deeper search says of 1.a3, in centipawns; the light one always says -72, a drop of just over ten points. */
function setup(deep1: number, cloud?: CloudSource) {
  const seen: { fen: string; nodes: number }[] = [];
  const analyse = async (req: { fen: string; nodes: number; multipv?: number; searchmoves?: string[] }) => {
    seen.push({ fen: req.fen, nodes: req.nodes });
    const deep = req.nodes >= 1_000_000;
    const i = at.get(positionKey(req.fen));
    const pos = parsePosition(req.fen)!;
    const only = req.searchmoves?.[0];
    const one = (pv: string[], cp: number): EngineLine => ({ pv, score: { cp } });
    let lines: EngineLine[];
    if (i === 0) lines = [only === 'a2a3' ? one(['a2a3', 'e7e5'], deep1) : one(['e2e4'], 40)];
    else if (i === 1) lines = [one(['e7e5'], deep ? -deep1 : 72)];
    else if (i === 6) lines = [only === 'a3a4' ? one(['a3a4', 'c8g4'], -700) : one(['g4g3'], 0)];
    else if (i === 7) lines = [one(['c8g4'], 700)];
    else if (i === 8) lines = [one(['f2f3'], -700)];
    else if (i !== undefined) lines = [one([only ?? uciOf(i)], 0)];
    else {
      const [from, dests] = [...pos.allDests()].find(([, d]) => d.size() > 0)!;
      lines = [one([describeMove(pos, { from, to: [...dests][0]! }).uci], 0)];
    }
    return { fen: req.fen, lines, nodes: req.nodes, depth: 20, ms: 1, cached: false };
  };
  const engine = { analyse, cached: () => undefined, signature: 'fake' } as unknown as EngineService;
  const facts = new FactService(engine, { cloud });
  const review = (you: Color, notSure: boolean) => new GameAnalyser(engine, facts).analyse({ rootFen: START_FEN, moves: MOVES, you, nodes: 400_000, max: 3, confirm: 12, notSure });
  return { facts, review, seen };
}

describe('a move whose label changes when the engine looks again (B11)', () => {
  it("the owner's own move: no label, no key moment, no puzzle material, and nothing remembered of it", async () => {
    const { review, facts } = setup(-50);
    const r = (await review('white', true))!;
    expect(r.plies[0]).toMatchObject({ san: 'a3', unsure: true });
    expect(r.plies[0]!.judged).toBeUndefined();
    expect(r.plies[0]!.tag).toBeUndefined();
    expect(facts.knownLabel(START_FEN, 'a3')).toBeUndefined();
    expect(r.moments.map((m) => m.san)).toEqual(['a4']);
    expect(r.numbers).toMatchObject({ moves: 4, unsure: 1, mistakes: 0, inaccuracies: 0, blunders: 1 });
  });

  it("the opponent's move is looked at again too, and gets no label either", async () => {
    const { review } = setup(-50);
    const r = (await review('black', true))!;
    expect(r.plies[0]!.unsure).toBe(true);
    expect(r.plies[0]!.judged).toBeUndefined();
    // it is not one of the owner's moves
    expect(r.numbers.unsure).toBeUndefined();
  });

  it('a hung piece always keeps its label', async () => {
    for (const you of ['white', 'black'] as const) {
      const { review } = setup(-50);
      const a4 = (await review(you, true))!.plies[6]!;
      expect(a4.judged).toMatchObject({ label: 'blunder' });
      expect(a4.judged!.why).toMatch(/queen/);
      expect(a4.unsure).toBeUndefined();
    }
  });

  it('two looks that agree keep the label, now sure', async () => {
    const { review } = setup(-75);
    for (const you of ['white', 'black'] as const) {
      const a3 = (await review(you, true))!.plies[0]!;
      expect(a3.judged).toMatchObject({ label: 'mistake', sure: true });
      expect(a3.unsure).toBeUndefined();
    }
  });

  it("Lichess's deep analysis settles it: its label stands", async () => {
    const cloud: CloudSource = {
      evaluate: async (fen) => (positionKey(fen) === positionKey(START_FEN) ? { depth: 45, knodes: 1, lines: [{ pv: ['e2e4'], score: { cp: 40 } }, { pv: ['a2a3', 'e7e5'], score: { cp: -50 } }] } : null),
    };
    const { review } = setup(-50, cloud);
    const a3 = (await review('white', true))!.plies[0]!;
    expect(a3.judged).toMatchObject({ label: 'inaccuracy', sure: true });
    expect(a3.unsure).toBeUndefined();
  });

  it('switched off: the deeper look decides for the owner, and no other move is looked at again', async () => {
    const { review, seen } = setup(-50);
    const mine = (await review('white', false))!;
    expect(mine.plies[0]!.judged).toMatchObject({ label: 'inaccuracy' });
    expect(mine.plies.some((p) => p.unsure)).toBe(false);
    seen.length = 0;
    const theirs = (await review('black', false))!;
    expect(theirs.plies[0]!.judged).toMatchObject({ label: 'mistake' });
    expect(seen.some((s) => s.nodes >= 1_000_000 && positionKey(s.fen) === positionKey(START_FEN))).toBe(false);
  });

  it('the same input gives the same output', async () => {
    const a = await setup(-50).review('white', true);
    const b = await setup(-50).review('white', true);
    expect(a).toEqual(b);
  });
});

describe('what the coach is told about such a move', () => {
  it('its facts have no verdict on it, so nothing contradicts the page; asked by name, the checked verdict is given', async () => {
    const { facts } = setup(-50);
    const lastMove = { san: 'a3', by: 'owner' as const, fenBefore: START_FEN };
    const graded = await facts.packet({ fen: FENS[1]!, you: 'white', lastMove });
    expect(graded.graded).toBeDefined();
    const quiet = await facts.packet({ fen: FENS[1]!, you: 'white', lastMove, deep: true, unsure: true });
    expect(quiet.graded).toBeUndefined();
    expect(quiet.lastVerdict).toBeUndefined();
    expect(facts.knownLabel(START_FEN, 'a3')).toBeUndefined();
    const asked = await facts.checkMove(START_FEN, 'a3', 'white');
    expect(asked).toMatchObject({ legal: true, source: { by: 'local' } });
    expect(facts.knownLabel(START_FEN, 'a3')).toMatchObject({ label: 'inaccuracy' });
  });

  it('only Lichess settles it afterwards', async () => {
    expect(await setup(-50).facts.settledByLichess(START_FEN)).toBe(false);
    const cloud: CloudSource = { evaluate: async () => ({ depth: 45, knodes: 1, lines: [{ pv: ['e2e4'], score: { cp: 40 } }] }) };
    expect(await setup(-50, cloud).facts.settledByLichess(START_FEN)).toBe(true);
  });
});
