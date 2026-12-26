// The short tune at the end of a game (feature I20): written out as notes, so nothing has to be
// downloaded and nobody else's sound is copied. The page plays them.

import type { Outcome } from './games.ts';

/** One note: its pitch in hertz, when it starts and how long it lasts, in seconds. */
export type Note = { hz: number; at: number; length: number };

const pitch = (semitonesFromA4: number) => 440 * 2 ** (semitonesFromA4 / 12);
const C5 = pitch(3);
const E5 = pitch(7);
const G5 = pitch(10);
const C6 = pitch(15);
const G4 = pitch(-2);
const E4 = pitch(-5);
const C4 = pitch(-9);
const D4 = pitch(-7);

const TUNES: Record<Outcome, readonly Note[]> = {
  // up a major chord, and the top note held
  win: [
    { hz: C5, at: 0, length: 0.16 },
    { hz: E5, at: 0.13, length: 0.16 },
    { hz: G5, at: 0.26, length: 0.16 },
    { hz: C6, at: 0.39, length: 0.55 },
  ],
  // three steps down, low and soft: a loss is for learning from, so it is not a jeer
  loss: [
    { hz: G4, at: 0, length: 0.24 },
    { hz: E4, at: 0.22, length: 0.24 },
    { hz: C4, at: 0.44, length: 0.6 },
  ],
  // two level notes: nobody won
  draw: [
    { hz: G4, at: 0, length: 0.24 },
    { hz: D4, at: 0.24, length: 0.24 },
    { hz: G4, at: 0.48, length: 0.45 },
  ],
};

export const tune = (outcome: Outcome): readonly Note[] => TUNES[outcome];
