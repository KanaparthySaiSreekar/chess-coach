// A picture of the board (I19, WP 3.13): which boards may be saved as one.

import { describe, expect, it } from 'vitest';
import { pictureAllowed, pictureName, type AppMode, type Mode } from '../src/index.ts';

describe('a picture of the board', () => {
  it('is never offered for a course, nor for a training session that can hold one, on any tab', () => {
    for (const tab of ['analysis', 'play', 'games', 'puzzles', 'openings', 'endgames'] as AppMode[]) {
      for (const board of ['course', 'session'] as Mode[]) expect(pictureAllowed(tab, board)).toBe(false);
    }
  });

  it('is offered on every tab with a board, and not where there is none', () => {
    for (const tab of ['analysis', 'play', 'puzzles', 'openings', 'endgames'] as AppMode[]) expect(pictureAllowed(tab, 'analysis')).toBe(true);
    expect(pictureAllowed('games', 'analysis')).toBe(false);
    expect(pictureAllowed('courses' as AppMode, 'analysis')).toBe(false);
  });

  it('has a file name with the date and time', () => {
    expect(pictureName(new Date(2026, 11, 3, 4, 5, 6))).toBe('chess-board-2026-12-03-040506.png');
  });
});
