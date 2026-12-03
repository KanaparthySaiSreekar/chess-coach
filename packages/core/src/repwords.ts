// A repertoire's words phrased from the facts (features D1, D13; CONTENT §7; TRACKER D99, D114): the
// why of a move of mine and the idea of the opponent's last move, straight from the reasons the app
// itself worked out (the "Why: …" of the fact about that move). Nothing else is said: a move whose
// facts give no reason gets no words (the coach explains it when asked, D12). Pure code: the same
// facts give the same words, and gate V3 still checks every sentence.

/** One position of the authoring worksheet, as `RepertoireService.worksheet` gives it. */
export type WordsSheetEntry = { key: string; move: string; last?: string; facts: readonly string[] };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The reasons of the fact about a move: "it develops your bishop; it attacks …" → ["develops your bishop", "attacks …"]. */
function reasonsFor(facts: readonly string[], san: string, theirs: boolean): string[] {
  const move = `\\{m:${esc(san)}\\}`;
  const subject = theirs ? new RegExp(`^\\w+: Their last move ${move}`) : new RegExp(`^\\w+: (${move} |Your strongest move is ${move}:)`);
  for (const f of facts) {
    if (!subject.test(f)) continue;
    const m = / Why: (.*)\.$/.exec(f);
    if (!m) continue;
    const parts = m[1]!
      .split('; ')
      .map((r) => r.trim())
      .filter((r) => r.startsWith('it '));
    if (parts.length) return parts.map((r) => r.slice(3));
  }
  return [];
}

const list = (xs: string[]) => (xs.length === 1 ? xs[0]! : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** "castles: your king gets safer…" keeps its explanation, after the other reasons: "castles and protects …: your king gets safer …" */
function join(xs: string[]): string {
  const tails = xs.filter((x) => x.includes(': ')).map((x) => x.slice(x.indexOf(': ') + 2));
  const heads = xs.map((x) => (x.includes(': ') ? x.slice(0, x.indexOf(': ')) : x));
  return tails.length ? `${list(heads)}: ${tails.join('; ')}` : list(heads);
}

/**
 * The words for one position. `reachedBy`: how many different moves of theirs lead to it (the idea is
 * kept once per position, so with more than one there is none).
 */
export function wordsFromFacts(e: WordsSheetEntry, reachedBy: number): { why?: string; idea?: string } {
  const mine = reasonsFor(e.facts, e.move, false);
  // their move is judged on the board before it, and a capture changed its square: "takes your pawn", not "on d4"
  const theirs = e.last && reachedBy <= 1 ? reasonsFor(e.facts, e.last, true).map((r) => r.replace(/^(takes your \w+) on \{sq:[a-h][1-8]\}$/, '$1')) : [];
  return { why: mine.length ? `{m:${e.move}} ${join(mine)}.` : undefined, idea: theirs.length ? `Their move {m:${e.last}} ${join(theirs)}.` : undefined };
}
