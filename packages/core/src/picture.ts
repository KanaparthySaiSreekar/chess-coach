// A picture of the board (feature I19): which boards may be saved as one, and what the file is called.

import type { AppMode, Mode } from './protocol.ts';

// Lists of what is allowed, so a tab or a kind of board added later has no picture until it is put here.
// A course's board is never put here: course material is not copied or shared (FEATURES §5, D28). Nor is a
// training session's, which can show a course's item.
const TABS: readonly AppMode[] = ['analysis', 'play', 'puzzles', 'openings', 'endgames', 'lessons'];
const BOARDS: readonly Mode[] = ['analysis', 'review', 'drill', 'opening', 'spar', 'lesson'];

/** May the board on this tab be saved or copied as a picture? `board` is what the shared board is being used for. */
export function pictureAllowed(tab: AppMode, board: Mode): boolean {
  return TABS.includes(tab) && BOARDS.includes(board);
}

/** The file's name, from the computer's own clock: chess-board-2026-12-03-142530.png */
export function pictureName(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `chess-board-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.png`;
}
