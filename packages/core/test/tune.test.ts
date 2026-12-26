import { describe, expect, it } from 'vitest';
import { tune, type Outcome } from '../src/index.ts';

describe('the tune at the end of a game (I20)', () => {
  const all: Outcome[] = ['win', 'loss', 'draw'];
  it('is short, every note can be heard, and the notes come in order', () => {
    for (const o of all) {
      const notes = tune(o);
      expect(notes.length).toBeGreaterThanOrEqual(3);
      expect(Math.max(...notes.map((n) => n.at + n.length))).toBeLessThan(1.5);
      for (const n of notes) expect([n.hz > 200, n.hz < 2000, n.length > 0.1]).toEqual([true, true, true]);
      expect(notes.map((n) => n.at)).toEqual(notes.map((n) => n.at).sort((a, b) => a - b));
    }
  });
  it('goes up for a win, down for a loss, and ends where it began for a draw', () => {
    const steps = (o: Outcome) => tune(o).slice(1).map((n, i) => Math.sign(n.hz - tune(o)[i]!.hz));
    expect(steps('win').every((s) => s > 0)).toBe(true);
    expect(steps('loss').every((s) => s < 0)).toBe(true);
    expect(tune('draw').at(-1)!.hz).toBe(tune('draw')[0]!.hz);
  });
});
