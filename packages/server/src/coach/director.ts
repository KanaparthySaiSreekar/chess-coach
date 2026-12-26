// The coach director (ARCHITECTURE §5.3, feature H14): plain code that decides whether an event
// goes to the coach at all, so a small model never has to decide when to stay quiet.

import type { FactPacket } from '@chess-coach/core';

export type Verbosity = 'silent' | 'key_moments' | 'every_move';

export type WakeDecision = { wake: boolean; reason: string };

/** Should the coach be woken for a move that was just played on the board? */
export function wakeOnMove(verbosity: Verbosity, packet: FactPacket): WakeDecision {
  if (verbosity === 'silent') return { wake: false, reason: 'silent: the coach only speaks when asked' };
  if (verbosity === 'every_move') return { wake: true, reason: 'every move' };
  const g = packet.graded;
  if (packet.over) return { wake: true, reason: 'the game ended' };
  if (g && g.live && (g.cls === 'mistake' || g.cls === 'blunder')) return { wake: true, reason: `the owner's move was a ${g.cls} in a live position` };
  return { wake: false, reason: 'not a key moment' };
}

/**
 * Does the owner ask the coach for a game ("play me", "you play black", "let's play")? The side is
 * theirs, when they said one. A question about a move or an opening ("should I play Nf3?", "how do I
 * play against the London?") is not one.
 */
export function asksToPlay(text: string): { side?: 'white' | 'black' } | null {
  const t = text.trim().toLowerCase().replace(/[’`]/g, "'");
  if (!t || t.split(/\s+/).length > 14) return null;
  // a square, a move, or a question word: they are asking about chess, not for a game
  if (/\b[a-h][1-8]\b|\bo-o\b/.test(t)) return null;
  if (/\b(?:what|which|why|how|when|where|should|if|did|does|was|were)\b/.test(t)) return null;
  const mine = /\b(?:i|me|i'll|ill|i'd|i'm|im)\s+(?:(?:will|want|wanna|to|would|like|can|could|am|be|play|take|have|as|with|the|playing)\s+)*(white|black)\b/.exec(t)?.[1];
  const yours = /\b(?:you|u|you'll|you're)\s+(?:(?:will|can|be|play|take|have|are|as|with|the|playing)\s+)*(white|black)\b/.exec(t)?.[1] ?? /^(?:ok(?:ay)?|no|then|so|now|please|just)?[,\s]*play\s+(?:as\s+|with\s+)?(white|black)\b/.exec(t)?.[1];
  const game = /\bplay\s+(?:with\s+|against\s+|vs\.?\s+)?(?:me|you|u)\b|\bplay\s+(?:me\s+)?(?:a|another|one)\s+(?:\w+\s+)?(?:game|match)\b|\b(?:let'?s|lets|shall we|can we|wanna|want to|we)\s+play\b(?!\s+(?:the|a|an|against)\b)|\b(?:a|another|new)\s+(?:game|match)\s+(?:with|against|vs)\s+(?:me|you|u|the coach)\b|\bchallenge\s+(?:me|you|u)\b/.test(t);
  if (!game && !yours && !(mine && /\bplay/.test(t))) return null;
  const side = mine ?? (yours ? (yours === 'white' ? 'black' : 'white') : undefined);
  return side ? { side: side as 'white' | 'black' } : {};
}

/** Does the owner's typed question ask for a move to play (so "ask first" applies)? */
export function asksForMove(text: string): boolean {
  return /\b(?:what|which)\b.{0,30}\b(?:should|do|would|can|could|shall)\b.{0,12}\b(?:i|we|you)\b.{0,20}\b(?:play|move|do)\b|\bbest move\b|\bwhat (?:now|next)\b|\bwhat(?:'s| is) the (?:right|correct|strongest) move\b|\bsuggest (?:a|me a) move\b/i.test(text);
}
