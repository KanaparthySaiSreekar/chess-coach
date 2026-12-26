// A repertoire's outline (features D10, D11; PLAN WP 8.12): the owner's choice of moves for a
// repertoire, chapter by chapter, as a file in content/repertoires/. Moves only: the outline says
// which opening the owner plays and against which replies they want a chapter; everything past
// its moves comes from the book (the masters' games) and is checked by the engine (D33).
//
// Each chapter is a line from the start. Its moves of mine are the moves the builder plays in those
// positions; its opponent's moves are replies the builder always prepares; and a line of the
// repertoire belongs to the deepest chapter whose position it passes through (by position, so a
// transposition lands in the right chapter).
//
// A chapter may also hold picked lines (D125): whole lines chosen by hand, each from the start, the
// spine the book fills in around. Their moves are the outline's like a chapter's, and a line of the
// repertoire that goes on from a picked line belongs to that line's chapter (the deepest place a line
// passes, a picked line's end or a chapter's position, decides; at the same place the picked line).
// A chapter with picked lines needs no moves of its own: then only its lines bring lines into it, the
// ones going on from them and the ones leaving them after a move of the opponent's (D128).

import { START_FEN, playLine, positionKey, type Color } from './chess.ts';
import { gateV1Line, lineSteps, lineText, type RepLine } from './repertoire.ts';

/** A picked line as the file writes it: the moves, or the moves with where they were checked. */
export type OutlineLineFile = string | { moves: string; source?: string };

export type OutlineFile = {
  id: string;
  name: string;
  colour: Color;
  about?: string;
  /**
   * Who drew up the chapter list (D13): the owner (their list, say a course's chapter headings) or
   * Claude (from the owner's choices). Either way every move in it is checked against the book.
   */
  listBy?: 'owner' | 'claude';
  /** who picked the chapters' lines (D13, D125), when the chapters have picked lines */
  linesBy?: 'owner' | 'claude';
  /**
   * The second book (D124): a move strong Lichess players play (rated from `repertoire.strongFrom` up,
   * rapid and classical) in at least as many games as the book rule asks counts as grounded too, where
   * the masters hardly play it. Off unless the outline says so.
   */
  secondBook?: boolean;
  /** the most lines for this repertoire (else the setting `repertoire.outlineLines`) */
  budget?: number;
  chapters: { moves?: string; name?: string; with?: string; lines?: OutlineLineFile[] }[];
};

/** A picked line (D125), read and checked. */
export type OutlineLine = {
  sans: string[];
  ucis: string[];
  /** the position after its last move */
  endKey: string;
  /** where it was checked (a study, a database), as the file says */
  source?: string;
};

export type OutlineChapter = {
  index: number;
  name: string;
  /** the chapter's moves from the start, as the rules write them (a chapter with only picked lines: the moves they share) */
  sans: string[];
  ucis: string[];
  /** the position after the chapter's last move */
  endKey: string;
  /** the chapter holds the lines where the opponent plays this move later (SAN) */
  with?: string;
  /** false: the file gave the chapter no moves, so only its picked lines bring lines into it */
  root: boolean;
  /** its picked lines (D125) */
  lines: OutlineLine[];
};

export type Outline = {
  id: string;
  name: string;
  colour: Color;
  /** who drew up the chapter list (D13) */
  listBy?: 'owner' | 'claude';
  /** who picked the chapters' lines (D125) */
  linesBy?: 'owner' | 'claude';
  /** the second book is used (D124) */
  secondBook: boolean;
  /** the most lines, when the outline sets it */
  budget?: number;
  chapters: OutlineChapter[];
  /** my move in each position the chapters name one for (position key → move) */
  mine: Map<string, { uci: string; san: string }>;
  /** the opponent's moves the chapters name (position key → their moves), always prepared */
  forced: Map<string, { uci: string; san: string }[]>;
  /** every position on a chapter's moves, the last one included */
  onPath: Set<string>;
  /** the positions on the picked lines' moves (D125), the last ones included */
  onLines: Set<string>;
  /** the moves on the chapters' own moves, as "position key + uci" (the rest of the outline's moves are on picked lines) */
  fromChapters: Set<string>;
};

const ID = /^[a-z0-9][a-z0-9-]{0,60}$/;

/** The SAN of a line written the PGN way ("1. Nf3 Nf6 2. b3"): numbers and results left out. */
export function outlineSans(moves: string): string[] {
  return moves
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\d+\.(\.\.)?/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));
}

const clean = (san: string) => san.replace(/[+#!?]+$/g, '');

/**
 * An outline file read and checked: every chapter's moves and picked lines legal from the start (gate
 * V1, naming the chapter and the move), no position where two of them play different moves of mine, no
 * chapter or picked line twice, a picked line starting with its chapter's moves and ending on a move of
 * mine. A file with a problem cannot be built.
 */
export function readOutline(raw: unknown): { ok: true; outline: Outline } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const f = raw as Partial<OutlineFile> | null;
  if (!f || typeof f !== 'object') return { ok: false, problems: ['the file is not an outline (an object with id, name, colour and chapters)'] };
  if (typeof f.id !== 'string' || !ID.test(f.id)) problems.push('the id must be lower-case letters, digits and dashes');
  if (typeof f.name !== 'string' || !f.name.trim()) problems.push('the outline has no name');
  if (f.colour !== 'white' && f.colour !== 'black') problems.push('the colour must be "white" or "black"');
  if (!Array.isArray(f.chapters) || !f.chapters.length) problems.push('the outline has no chapters');
  if (f.secondBook !== undefined && typeof f.secondBook !== 'boolean') problems.push('"secondBook" must be true or false');
  if (f.budget !== undefined && (!Number.isInteger(f.budget) || f.budget < 1)) problems.push('"budget" must be a whole number of lines');
  if (problems.length) return { ok: false, problems };
  const colour = f.colour as Color;
  const chapters: OutlineChapter[] = [];
  const mine = new Map<string, { uci: string; san: string; where: string }>();
  const forced = new Map<string, { uci: string; san: string }[]>();
  const onPath = new Set<string>();
  const onLines = new Set<string>();
  const fromChapters = new Set<string>();
  const seen = new Map<string, number>();
  const seenLines = new Map<string, string>();
  /** a line's moves into the maps; null when it is not legal (the problem is said) */
  const take = (sans: string[], label: string, positions: Set<string>) => {
    const line: RepLine = { repertoire: 0, colour, startFen: START_FEN, moves: sans };
    const v1 = gateV1Line(line);
    if (v1.result !== 'pass') {
      problems.push(`${label}: ${v1.detail}`);
      return null;
    }
    const { steps } = lineSteps(line);
    for (const s of steps) {
      const key = positionKey(s.fenBefore);
      positions.add(key);
      if (positions === onPath) fromChapters.add(`${key} ${s.uci}`);
      if (s.mine) {
        const prev = mine.get(key);
        if (prev && prev.uci !== s.uci) problems.push(`${label}: after ${lineText(START_FEN, sans, s.index)} it plays ${s.san}, but ${prev.where} plays ${prev.san} there`);
        else if (!prev) mine.set(key, { uci: s.uci, san: s.san, where: label.replace(/ \(.*$/, '') });
      } else {
        const list = forced.get(key) ?? [];
        if (!list.some((x) => x.uci === s.uci)) list.push({ uci: s.uci, san: s.san });
        forced.set(key, list);
      }
    }
    const endKey = positionKey(positionAfter(START_FEN, sans));
    positions.add(endKey);
    return { steps, endKey };
  };
  f.chapters!.forEach((c, i) => {
    const label = `chapter ${i + 1}${typeof c?.moves === 'string' ? ` (${c.moves})` : typeof c?.name === 'string' ? ` (${c.name})` : ''}`;
    if (!c || typeof c !== 'object') return problems.push(`${label}: it is not a chapter`);
    if (c.lines !== undefined && !Array.isArray(c.lines)) return problems.push(`${label}: "lines" must be a list of lines`);
    const picked = c.lines ?? [];
    if (c.moves !== undefined && typeof c.moves !== 'string') return problems.push(`${label}: "moves" must be a line`);
    const sans = typeof c.moves === 'string' ? outlineSans(c.moves) : [];
    if (!sans.length && !picked.length) return problems.push(`${label}: it has no moves and no lines`);
    if (c.with !== undefined && (typeof c.with !== 'string' || !c.with.trim())) return problems.push(`${label}: "with" must name a move`);
    if (sans.length) {
      const same = `${sans.map(clean).join(' ')}|${c.with ?? ''}`;
      if (seen.has(same)) return problems.push(`${label}: the same as chapter ${seen.get(same)! + 1}`);
      seen.set(same, i);
    }
    const root = sans.length ? take(sans, label, onPath) : null;
    if (sans.length && !root) return;
    const lines: OutlineLine[] = [];
    picked.forEach((l, j) => {
      const text = typeof l === 'string' ? l : l && typeof l === 'object' && typeof l.moves === 'string' ? l.moves : null;
      const where = `${label.replace(/ \(.*$/, '')}, line ${j + 1}`;
      if (text === null) return problems.push(`${where}: a line is its moves, or an object with "moves" (and "source")`);
      const source = typeof l === 'object' && typeof l.source === 'string' && l.source.trim() ? l.source.trim() : undefined;
      const ls = outlineSans(text);
      if (!ls.length) return problems.push(`${where}: it has no moves`);
      if (sans.length && (ls.length < sans.length || sans.some((s, k) => clean(s) !== clean(ls[k]!)))) return problems.push(`${where}: it does not start with the chapter's moves (${c.moves})`);
      const key = ls.map(clean).join(' ');
      if (seenLines.has(key)) return problems.push(`${where}: the same as ${seenLines.get(key)}`);
      seenLines.set(key, where);
      const r = take(ls, `${where} (${text})`, onLines);
      if (!r) return;
      if (!r.steps.at(-1)!.mine) return problems.push(`${where}: it ends on the opponent's move (${r.steps.at(-1)!.san}): end it with a move of mine`);
      for (const s of r.steps) onPath.add(positionKey(s.fenBefore));
      onPath.add(r.endKey);
      lines.push({ sans: r.steps.map((s) => s.san), ucis: r.steps.map((s) => s.uci), endKey: r.endKey, source });
    });
    // a chapter with only picked lines starts where they part
    const base = root ? { sans: root.steps.map((s) => s.san), ucis: root.steps.map((s) => s.uci), endKey: root.endKey } : shared(lines);
    if (!base) return;
    chapters.push({ index: i, name: (typeof c.name === 'string' && c.name.trim()) || '', ...base, with: c.with ? clean(c.with.trim()) : undefined, root: !!root, lines });
  });
  if (problems.length) return { ok: false, problems };
  // a chapter without a name is named by its moves; two chapters on the same moves are told apart by "with"
  for (const ch of chapters) {
    if (ch.name) continue;
    const base = lineText(START_FEN, ch.sans);
    const twin = chapters.some((o) => o !== ch && o.root && ch.root && o.endKey === ch.endKey);
    const dots = colour === 'white' ? '...' : '';
    ch.name = ch.with ? `${base} (with ${dots}${ch.with})` : twin ? `${base} (other moves)` : base;
  }
  const by = (x: unknown) => (x === 'owner' || x === 'claude' ? x : undefined);
  return {
    ok: true,
    outline: {
      id: f.id!,
      name: f.name!.trim(),
      colour,
      listBy: by(f.listBy),
      linesBy: by(f.linesBy),
      secondBook: f.secondBook === true,
      budget: f.budget,
      chapters,
      mine: new Map([...mine].map(([k, v]) => [k, { uci: v.uci, san: v.san }])),
      forced,
      onPath,
      onLines,
      fromChapters,
    },
  };
}

/** The moves a chapter's picked lines share from the start, and the position after them. */
function shared(lines: OutlineLine[]): { sans: string[]; ucis: string[]; endKey: string } | null {
  if (!lines.length) return null;
  let n = lines[0]!.ucis.length;
  for (const l of lines) {
    let k = 0;
    while (k < n && k < l.ucis.length && l.ucis[k] === lines[0]!.ucis[k]) k++;
    n = k;
  }
  const sans = lines[0]!.sans.slice(0, n);
  return { sans, ucis: lines[0]!.ucis.slice(0, n), endKey: positionKey(positionAfter(START_FEN, sans)) };
}

/** The position after a line's moves (the line is legal: checked first). */
export function positionAfter(startFen: string, moves: readonly string[]): string {
  const r = playLine(startFen, [...moves]);
  return r.fens.at(-1) ?? startFen;
}

/**
 * The chapter a line belongs to: the deepest chapter whose position the line passes through (and,
 * for a chapter "with" a move, where the opponent plays that move later), or the chapter of the
 * deepest picked line it goes on from (D125; at the same depth the picked line wins). A line that
 * passes through neither but leaves a picked line of a chapter with no moves of its own after one of
 * the opponent's moves at least goes in that chapter (D128: the picked line it follows furthest; as
 * far, the chapter with more such lines, then the first). `ply`: where the chapter starts in the line.
 * Any other line gets a chapter of its own, named by its moves up to the opponent's first move the
 * outline does not have, and the opening's name when the book of names has one.
 */
export function chapterOf(line: RepLine, outline: Outline, openingName?: (fens: string[]) => string | undefined): { name: string; index: number; auto: boolean; ply: number } {
  const r = playLine(line.startFen, line.moves);
  const fens = r.fens;
  const keys = fens.map(positionKey);
  const sans = r.infos.map((i) => clean(i.san));
  let best: { ch: OutlineChapter; ply: number; picked: boolean } | null = null;
  for (const ch of outline.chapters) {
    if (!ch.root) continue;
    const ply = keys.indexOf(ch.endKey);
    if (ply < 0) continue;
    if (ch.with) {
      // the opponent's moves after the chapter's position
      const theirs = sans.filter((_, i) => i >= ply && mover(line, i) !== line.colour);
      if (!theirs.includes(ch.with)) continue;
    } else if (outline.chapters.some((o) => o !== ch && o.root && o.endKey === ch.endKey && o.with && sans.filter((_, i) => i >= ply && mover(line, i) !== line.colour).includes(o.with))) continue;
    if (!best || ply > best.ply || (ply === best.ply && ch.with && !best.ch.with)) best = { ch, ply, picked: false };
  }
  // a picked line the line follows move by move beats one it only reaches by another order of moves
  let followed = false;
  for (const ch of outline.chapters)
    for (const l of ch.lines) {
      const ply = keys.indexOf(l.endKey);
      if (ply < 0) continue;
      const same = ply === l.sans.length && l.sans.every((s, k) => clean(s) === sans[k]);
      if (!best || ply > best.ply || (ply === best.ply && (!best.picked || (same && !followed)))) {
        best = { ch, ply, picked: true };
        followed = same;
      }
    }
  if (best) {
    // a picked line's chapter starts where the chapter does in this line (or, reached by another order of moves, at the picked line's end)
    const start = best.picked ? keys.indexOf(best.ch.endKey) : best.ply;
    return { name: best.ch.name, index: best.ch.index, auto: false, ply: start >= 0 && start <= best.ply ? start : best.ply };
  }
  // off a picked line of a chapter with no moves of its own (D128): that chapter, if the line shares
  // one of the opponent's moves with it (a picked line is from the start)
  if (positionKey(line.startFen) === positionKey(START_FEN)) {
    let near: { ch: OutlineChapter; ply: number; count: number } | null = null;
    for (const ch of outline.chapters) {
      if (ch.root) continue;
      let ply = 0;
      let count = 0;
      for (const l of ch.lines) {
        let k = 0;
        while (k < l.sans.length && k < sans.length && clean(l.sans[k]!) === sans[k]) k++;
        if (k > ply) [ply, count] = [k, 1];
        else if (k === ply && k > 0) count++;
      }
      if (!sans.slice(0, ply).some((_, i) => mover(line, i) !== line.colour)) continue;
      if (!near || ply > near.ply || (ply === near.ply && count > near.count)) near = { ch, ply, count };
    }
    if (near) {
      const start = keys.indexOf(near.ch.endKey);
      return { name: near.ch.name, index: near.ch.index, auto: false, ply: start >= 0 && start <= near.ply ? start : near.ply };
    }
  }
  // off the outline: the moves up to the opponent's first move that leaves it
  let cut = line.moves.length;
  for (let i = 0; i < line.moves.length; i++) {
    if (!outline.onPath.has(keys[i + 1]!) && mover(line, i) !== line.colour) {
      cut = i + 1;
      break;
    }
  }
  const base = lineText(line.startFen, line.moves, cut);
  const known = openingName?.(fens.slice(0, cut + 1));
  return { name: known ? `${base} (${known})` : base, index: outline.chapters.length, auto: true, ply: cut };
}

/** Who plays the move at this index of a line. */
function mover(line: RepLine, index: number): Color {
  const first: Color = line.startFen.split(' ')[1] === 'b' ? 'black' : 'white';
  return index % 2 === 0 ? first : first === 'white' ? 'black' : 'white';
}
