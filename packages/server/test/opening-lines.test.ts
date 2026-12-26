import { describe, expect, it } from 'vitest';
import { lineSteps, positionKey, repertoireLines, type Color, type ContentItem, type RepLine } from '@chess-coach/core';
import { Db } from '../src/db.ts';
import { OpeningTrainer } from '../src/opening-drill.ts';

// PLAN WP 8.20: whole lines in Practice (D14). The app plays the opponent's moves, the owner theirs;
// nothing is shown before they have tried.
function setup(pgn: string, colour: Color, o: { newMoves?: 'ask' | 'show'; newPerDay?: number; guard?: (fens: string[]) => string | null } = {}) {
  const db = new Db(':memory:');
  const rep = db.addRepertoire({ name: 'Mine', colour, source: 'pasted:2026-12-02', licence: 'own', level: '400–700' });
  const lines = repertoireLines(pgn, colour).lines.map((l, i) => ({ ...l, repertoire: rep, order: i }));
  const ids = lines.map((line) => db.saveContent(`rep:${rep}|${line.moves.join(' ')}`, { type: 'repertoire', status: 'live', source: 'pasted:2026-12-02', licence: 'own', level: '400–700', engine: 'test', gates: [], body: line } as ContentItem<RepLine>));
  // words for every move of mine, so that a leak would be seen
  for (const line of lines) for (const s of lineSteps(line).steps) if (s.mine) db.setRepText(rep, positionKey(s.fenBefore), { fen: s.fenBefore, uci: s.uci, san: s.san, why: `{m:${s.san}} is the plan.` });
  let now = new Date('2026-12-02T12:00:00Z');
  const trainer = new OpeningTrainer({
    db,
    schedule: () => ({ reviewCap: 50, maxDays: 365 }),
    guard: o.guard ?? (() => null),
    depthMoves: () => 9,
    whyEvery: () => 0,
    newPerDay: () => o.newPerDay ?? 10,
    drill: () => 'lines',
    newMoves: () => o.newMoves ?? 'ask',
    replyMs: 0,
    storedUnderData: true,
    onChange: () => {},
    now: () => now,
  });
  trainer.sync();
  trainer.setScope(rep);
  return { db, rep, ids, trainer, later: (days: number) => (now = new Date(now.getTime() + days * 86_400_000)) };
}
type Trainer = ReturnType<typeof setup>['trainer'];
const at = (t: Trainer) => t.view.line.join(' ');
/** Plays these moves ("e2e4"), each when the line asks for it. */
async function play(t: Trainer, ...moves: string[]) {
  for (const m of moves) {
    await expect.poll(() => t.view.status).toBe('ask');
    const before = at(t);
    t.move(m.slice(0, 2), m.slice(2, 4));
    await expect.poll(() => t.view.status === 'done' || at(t) !== before).toBe(true);
  }
}

const BLACK = '1. e4 c5 2. Nf3 Nc6 *\n\n1. d4 Nf6 2. c4 g6 *';

describe('whole lines (D14, WP 8.20)', () => {
  it('as Black the app plays first, then asks: nothing about the answer is sent before the owner has tried', async () => {
    const { trainer } = setup(BLACK, 'black');
    expect(trainer.next()).toEqual({ ok: true });
    await expect.poll(() => trainer.view.status).toBe('ask');
    expect(trainer.view).toMatchObject({ you: 'black', line: ['e4'], run: { why: 'new', total: 2, moves: [{ san: 'e4', mine: false }], lastMove: ['e2', 'e4'] } });
    expect(JSON.stringify(trainer.view)).not.toMatch(/c5|is the plan/);
  });

  it('a right move goes on by itself, to the end of the line; a line played clean is learned, and the next one is another', async () => {
    const { db, rep, trainer } = setup(BLACK, 'black');
    trainer.next();
    await play(trainer, 'c7c5', 'b8c6');
    await expect.poll(() => trainer.view.status).toBe('done');
    expect(trainer.view.run!.moves.map((m) => [m.san, m.result])).toEqual([['e4', undefined], ['c5', 'right'], ['Nf3', undefined], ['Nc6', 'right']]);
    expect(trainer.view.lines).toEqual({ total: 2, learned: 1 });
    expect([...db.lineRuns(rep).values()]).toMatchObject([{ runs: 1, clean: 1 }]);
    trainer.next();
    await expect.poll(() => trainer.view.status).toBe('ask');
    expect(trainer.view.line).toEqual(['d4']);
  });

  it('a wrong move is tried again; a second one shows the move, which is played, read and gone on from', async () => {
    const { db, trainer } = setup(BLACK, 'black');
    trainer.next();
    await expect.poll(() => trainer.view.status).toBe('ask');
    trainer.move('e7', 'e5');
    expect(trainer.view).toMatchObject({ status: 'ask', played: 'e5', run: { slipAt: 'e5' } });
    expect(JSON.stringify(trainer.view)).not.toMatch(/"c5"|is the plan/); // still theirs to find
    trainer.move('d7', 'd5');
    expect(trainer.view).toMatchObject({ status: 'wrong', played: 'd5', move: { san: 'c5' }, why: 'c5 is the plan.' });
    trainer.move('c7', 'c5');
    await expect.poll(() => trainer.view.run?.waits).toBe(true);
    expect(trainer.view.status).toBe('right');
    trainer.goOn();
    await play(trainer, 'b8c6');
    await expect.poll(() => trainer.view.status).toBe('done');
    expect(trainer.view.run!.moves.filter((m) => m.mine).map((m) => m.result)).toEqual(['missed', 'right']);
    expect(trainer.view.lines).toEqual({ total: 2, learned: 0 }); // not clean: not learned
    const id = trainer.view.run!.ids[0]!;
    expect(db.attemptsOf(id)).toMatchObject([{ result: 'shown', misses: 2 }]);
    // the same line again, from memory
    trainer.again();
    await play(trainer, 'c7c5', 'b8c6');
    await expect.poll(() => trainer.view.status).toBe('done');
    expect(trainer.view.lines).toEqual({ total: 2, learned: 1 });
  });

  it('the hint shows the piece, the second one the move; "Show me" shows it at once', async () => {
    const { trainer } = setup(BLACK, 'black');
    trainer.next();
    await expect.poll(() => trainer.view.status).toBe('ask');
    trainer.hint();
    expect(trainer.view).toMatchObject({ status: 'ask', hintAt: 'c7' });
    expect(trainer.view.move).toBeUndefined();
    trainer.hint();
    expect(trainer.view).toMatchObject({ status: 'wrong', move: { san: 'c5' } });
    trainer.move('c7', 'c5');
    await expect.poll(() => trainer.view.run?.waits).toBe(true);
    trainer.goOn();
    await expect.poll(() => trainer.view.status).toBe('ask');
    expect(trainer.view.hintAt).toBeUndefined();
    trainer.showMove();
    expect(trainer.view).toMatchObject({ status: 'wrong', move: { san: 'Nc6' } });
  });

  it('"Show me first": a new line is shown move by move, then played from memory', async () => {
    const { trainer } = setup('1. e4 e5 2. Nf3 *', 'white', { newMoves: 'show' });
    trainer.next();
    expect(trainer.view).toMatchObject({ status: 'learn', move: { san: 'e4' }, run: { pass: 'learn' } });
    trainer.move('e2', 'e4');
    await expect.poll(() => trainer.view.status === 'learn' && trainer.view.move?.san).toBe('Nf3');
    trainer.move('g1', 'f3');
    await expect.poll(() => trainer.view.status).toBe('memory');
    trainer.goOn();
    await play(trainer, 'e2e4', 'g1f3');
    await expect.poll(() => trainer.view.status).toBe('done');
    expect(trainer.view.lines).toEqual({ total: 1, learned: 1 });
  });

  it("the day's new positions used up: it says so, and a new line can be learned all the same", async () => {
    const { trainer } = setup(BLACK, 'black', { newPerDay: 2 });
    trainer.next();
    await play(trainer, 'c7c5', 'b8c6');
    await expect.poll(() => trainer.view.status).toBe('done');
    trainer.next(); // no new one left today: the line already known
    await expect.poll(() => trainer.view.status).toBe('ask');
    expect(trainer.view).toMatchObject({ line: ['e4'], run: { why: 'again' } });
    trainer.learnNew();
    await expect.poll(() => trainer.view.status).toBe('ask');
    expect(trainer.view).toMatchObject({ line: ['d4'], run: { why: 'new' } });
  });

  it('what is due comes first, and a right answer ahead of its day leaves the schedule alone', async () => {
    const { db, trainer, later } = setup(`${BLACK}\n\n1. c4 e5 2. Nc3 Nf6 *`, 'black');
    trainer.next();
    await play(trainer, 'c7c5', 'b8c6');
    await expect.poll(() => trainer.view.status).toBe('done');
    const id = trainer.view.run!.ids[0]!;
    const due = db.getCard(id)!.dueAt;
    trainer.again();
    await play(trainer, 'c7c5', 'b8c6');
    await expect.poll(() => trainer.view.status).toBe('done');
    expect(db.getCard(id)!.dueAt).toBe(due);
    trainer.next();
    await play(trainer, 'g8f6', 'g7g6');
    await expect.poll(() => trainer.view.status).toBe('done');
    later(60); // two lines are due and a third has never been played
    trainer.next();
    await expect.poll(() => trainer.view.status).toBe('ask');
    expect(trainer.view).toMatchObject({ line: ['e4'], run: { why: 'due' } });
  });

  it('the trap pack is practised whenever it is chosen, whatever the day has left', () => {
    const { trainer } = setup(BLACK, 'black', { newPerDay: 0 });
    expect(trainer.next()).toEqual({ ok: false, reason: expect.stringMatching(/today's 0 new positions/) });
    trainer.setScope(null, undefined, true);
    expect(trainer.view.scope).toMatchObject({ traps: true });
  });

  it('a line of a game still being played is left out, and says why', () => {
    const { trainer } = setup(BLACK, 'black', { guard: () => 'This is from a game you are still playing.' });
    expect(trainer.next()).toEqual({ ok: false, reason: 'This is from a game you are still playing.' });
    expect(trainer.view.status).toBe('idle');
  });

  it('a line taken out of the repertoire while it is played ends there', async () => {
    const { db, ids, trainer } = setup(BLACK, 'black');
    trainer.next();
    await expect.poll(() => trainer.view.status).toBe('ask');
    for (const id of ids) db.setContentStatus(id, 'quarantined');
    trainer.sync();
    expect(trainer.view.status).toBe('idle');
    expect(trainer.next()).toEqual({ ok: false, reason: 'Nothing to practise in this choice yet: none of its lines are live.' });
  });
});
