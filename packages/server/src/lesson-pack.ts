// The lesson pack (features F1, F5; CONTENT §8; PLAN WP 9.1, 9.2, 9.4, 9.8): content/lessons.json and
// content/model-games.json through the gates, like any content:
//   V1  every position and move is legal (core/lesson.ts)
//   V2  every assertion holds, by the rules or by the engine; every move shown is sound, or is shown as
//       the mistake it is; a problem has one answer (the puzzles' own gate), or, where several moves
//       carry the idea, each of them is sound
//   V3  every sentence passes the live validator against the position it is said about
//   V6  the envelope; V8  the teaching shape
// An entry is gated again only when it, the engine or the budget changes. A lesson with one bad
// sentence is quarantined whole: half a lesson teaches the wrong thing.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  START_FEN,
  anyToMove,
  checkAssert,
  describeMove,
  gateV1Game,
  gateV1Lesson,
  gateV6,
  gateV8Game,
  gateV8Lesson,
  legalMoves,
  parsePosition,
  positionsOf,
  problemPuzzle,
  statusAfter,
  validateSay,
  verdictOf,
  winChance,
  type Color,
  type ConceptLadder,
  type ContentItem,
  type ContentType,
  type Fact,
  type GateResult,
  type Lesson,
  type LessonAssert,
  type LessonFile,
  type LessonItem,
  type LessonProblem,
  type ModelGame,
  type ModelGameFile,
  type ModelGameItem,
  type Puzzle,
  type VocabularyLevel,
  type WorkedExample,
} from '@chess-coach/core';
import { asGoodAs, type ContentService } from './content.ts';
import type { Db } from './db.ts';
import type { EngineService } from './engine/service.ts';
import type { FactService } from './facts-service.ts';

/** A move shown as good may cost this many points of winning chances at most (the repertoire's rule). */
export const MAX_DROP = 4;
/** A move shown as a mistake must cost at least this much (Lichess's line for a mistake). */
export const MIN_MISTAKE = 10;
/** Winning chances from which a position may be called winning. */
const WINNING = 85;
export const EMPTY_BOARD = '8/8/8/8/8/8/8/8 w - - 0 1';

export type ProblemBody = Puzzle & { free?: boolean; ask?: string };
type Checked = { item: ContentItem<object>; problems: { key: string; item: ContentItem<ProblemBody> }[] };
/** What a sentence is said about: the board, whose side the words are on, the move that led there and the one shown next. */
type Said = { fen: string; you: Color; before?: { fen: string; san: string }; next?: string };

export const problemKey = (lesson: string, step: number, i: number) => `lesson_problem:${lesson}/${step}/${i}`;
const result = (gate: 'V2' | 'V3', problems: string[]): GateResult => (problems.length ? { gate, result: 'fail', detail: problems.join(' · ') } : { gate, result: 'pass' });

export class LessonPack {
  private readonly o: {
    db: Db;
    engine: EngineService;
    facts: FactService;
    content: Pick<ContentService, 'gateV2' | 'gateV3'>;
    ladder: ConceptLadder;
    vocabulary: () => VocabularyLevel;
    nodes: () => number;
    autoApprove: () => boolean;
    lessonsFile: string;
    gamesFile: string;
    /** the topics of the Endgames tab: a lesson may only send the owner to one that is there */
    endgameTopics: () => string[];
    log?: (msg: string) => void;
  };

  constructor(o: LessonPack['o']) {
    this.o = o;
  }

  lessons(): Lesson[] {
    return (JSON.parse(readFileSync(this.o.lessonsFile, 'utf8')) as LessonFile).lessons;
  }
  games(): ModelGame[] {
    return (JSON.parse(readFileSync(this.o.gamesFile, 'utf8')) as ModelGameFile).games;
  }

  /** Gate every lesson and model game that is new or changed; one no longer in its file is put aside. */
  async sync(o: { force?: boolean; onLive?: () => void } = {}): Promise<{ checked: number; live: number; quarantined: number; skipped: number }> {
    const out = { checked: 0, live: 0, quarantined: 0, skipped: 0 };
    const lessons = this.lessons();
    const run = async <T extends { id: string }>(type: 'lesson' | 'model_game', entries: T[], gate: (x: T, order: number) => Promise<Checked>) => {
      const existing = this.o.db.contentKeys(type);
      for (const [order, x] of entries.entries()) {
        const key = `${type}:${x.id}`;
        const version = createHash('sha256').update(JSON.stringify([x, order, this.o.engine.signature, this.o.nodes()])).digest('hex').slice(0, 16);
        const was = existing.find((e) => e.key === key);
        const before = was ? (this.o.db.getContent(was.id) as unknown as ContentItem<{ version?: string }>) : undefined;
        if (!o.force && before && before.status !== 'draft' && before.body.version === version) {
          out.skipped++;
          continue;
        }
        const checked = await gate(x, order);
        // the problems first: a lesson that is live has its problems ready
        for (const p of checked.problems) this.o.db.saveContent(p.key, p.item);
        this.o.db.saveContent(key, { ...checked.item, body: { ...checked.item.body, version } });
        out.checked++;
        if (checked.item.status === 'quarantined') out.quarantined++;
        else if (checked.item.status === 'live') {
          out.live++;
          o.onLive?.();
        }
        const why = checked.item.gates.filter((g) => g.result === 'fail').map((g) => `${g.gate}: ${g.detail}`);
        this.o.log?.(`${type} ${x.id}: ${checked.item.status}${why.length ? ` (${why.join(' | ')})` : ''}`);
      }
      for (const e of existing) if (!entries.some((x) => `${type}:${x.id}` === e.key) && e.status !== 'draft') this.o.db.setContentStatus(e.id, 'draft');
    };
    await run('lesson', lessons, (l, i) => this.gateLesson(l, i, lessons));
    await run('model_game', this.games(), (g, i) => this.gateGame(g, i));
    return out;
  }

  private envelope<T extends object>(type: ContentType, body: T, id: string, level: string): ContentItem<T> {
    return { type, status: 'draft', source: `file:content/${type === 'model_game' ? 'model-games' : 'lessons'}.json#${id}`, licence: 'project', level, engine: `${this.o.engine.signature}, ${this.o.nodes()} nodes`, gates: [], body };
  }

  private finish<T extends object>(item: ContentItem<T>, gates: GateResult[]): ContentItem<T> {
    const checked = { ...item, gates: [...gates] };
    checked.gates.push(gateV6(checked, { storedUnderData: true, engineRan: true }));
    const status = statusAfter(item.type, checked.gates) === 'quarantined' ? 'quarantined' : this.o.autoApprove() ? 'live' : 'machine-verified';
    return { ...checked, status };
  }

  /** Every gate over one lesson, with the problems written for it. Nothing is stored. */
  async gateLesson(l: Lesson, order: number, all: readonly Lesson[]): Promise<Checked> {
    const first = l.steps.find((s): s is WorkedExample => s.kind === 'worked_example');
    const base = this.envelope<LessonItem>('lesson', { ...l, order, fen: first?.fen ?? EMPTY_BOARD }, l.id, l.band);
    const v1 = gateV1Lesson(l);
    const v8 = gateV8Lesson(l, all);
    if (v1.result !== 'pass') return { item: this.finish(base, [v1, { gate: 'V2', result: 'n/a', detail: 'not run: a move is not legal' }, { gate: 'V3', result: 'n/a', detail: 'not run: a move is not legal' }, v8]), problems: [] };
    const v2: string[] = [];
    const v3: string[] = [];
    const problems: Checked['problems'] = [];
    for (const [n, s] of l.steps.entries()) {
      const where = `step ${n + 1}`;
      if (s.kind === 'worked_example') {
        for (const x of await this.example(s)) v2.push(`${where}: ${x}`);
        for (const x of await this.sentences(s.fen, s.line, s.words, parsePosition(s.fen)!.turn)) v3.push(`${where}: ${x}`);
      } else if (s.kind === 'endgame') {
        if (!this.o.endgameTopics().includes(s.topic)) v2.push(`${where}: there is no endgame topic "${s.topic}"`);
      } else {
        for (const [i, p] of (s.problems ?? []).entries()) {
          const at = `${where}, problem ${i + 1}`;
          const r = await this.problem(p, l);
          for (const x of r.v2) v2.push(`${at}: ${x}`);
          for (const x of r.v3) v3.push(`${at}: ${x}`);
          problems.push({ key: problemKey(l.id, n, i), item: r.item });
        }
      }
    }
    return { item: this.finish(base, [v1, result('V2', v2), result('V3', v3), v8]), problems };
  }

  /** Every gate over one model game. Nothing is stored. */
  async gateGame(g: ModelGame, order: number): Promise<Checked> {
    const base = this.envelope<ModelGameItem>('model_game', { ...g, order, fen: START_FEN }, g.id, g.band);
    const v1 = gateV1Game(g, START_FEN);
    const v8 = gateV8Game(g);
    const line = positionsOf(START_FEN, g.moves);
    if (v1.result !== 'pass' || !line.ok) return { item: this.finish(base, [v1, { gate: 'V2', result: 'n/a', detail: 'not run: a move is not legal' }, { gate: 'V3', result: 'n/a', detail: 'not run: a move is not legal' }, v8]), problems: [] };
    const you: Color = (g.guess[0] ?? 0) % 2 === 0 ? 'white' : 'black';
    const v2: string[] = [];
    // a move the owner is asked to find must be a good one
    for (const i of g.guess) {
      const drop = await this.drop(line.fens[i]!, line.sans[i]!, you);
      if (drop > MAX_DROP) v2.push(`${line.sans[i]} is asked for, but it gives up ${drop.toFixed(1)} points of winning chances`);
    }
    const v3 = await this.sentences(START_FEN, g.moves, ['', ...g.words], you);
    return { item: this.finish(base, [v1, result('V2', v2), result('V3', v3), v8]), problems: [] };
  }

  /** What a move gives up, in points of winning chances, by the engine. */
  async drop(fen: string, san: string, you: Color): Promise<number> {
    const r = await this.o.facts.checkMove(fen, san, you);
    return r.legal ? r.grade.drop : 100;
  }

  /** V2 for a worked example: every move sound unless it is shown as a mistake (then it must be one), and the assertions. */
  private async example(s: WorkedExample): Promise<string[]> {
    const out: string[] = [];
    const line = positionsOf(s.fen, s.line);
    if (!line.ok) return ['the line is not legal'];
    const you = parsePosition(s.fen)!.turn;
    for (const [i, san] of line.sans.entries()) {
      const drop = await this.drop(line.fens[i]!, san, you);
      if (s.wrong?.includes(i)) {
        if (drop < MIN_MISTAKE) out.push(`${san} is shown as a mistake, but it gives up only ${drop.toFixed(1)} points of winning chances`);
      } else if (drop > MAX_DROP) out.push(`${san} is not a sound move: it gives up ${drop.toFixed(1)} points of winning chances`);
    }
    for (const a of s.assert) {
      const r = checkAssert(s, a) ?? (await this.engineAssert(s, a, line.fens, line.sans, you));
      if (!r.ok) out.push(r.detail ?? `"${a.is}" does not hold`);
    }
    return out;
  }

  /** The assertions only the engine can settle: the one good move, a won position, a draw. */
  private async engineAssert(s: WorkedExample, a: LessonAssert, fens: string[], sans: string[], you: Color): Promise<{ ok: boolean; detail?: string }> {
    const no = (detail: string) => ({ ok: false, detail });
    const at = a.at ?? (a.is === 'only_move' ? 0 : s.line.length);
    const fen = fens[at];
    const pos = fen ? parsePosition(fen) : null;
    if (!fen || !pos) return no(`there is no position after ${at} moves`);
    if (a.is === 'only_move') {
      const next = sans[at];
      if (!next) return no('there is no move after the last position');
      if (legalMoves(pos).length === 1) return { ok: true };
      const r = await this.o.engine.analyse({ fen, nodes: this.o.nodes(), multipv: 2, pool: 'analysis' });
      const [best, second] = r.lines;
      if (!best || best.pv[0] !== describeMove(pos, anyToMove(pos, next)!).uci) return no(`${next} is called the only move, but the engine plays another`);
      const other = second?.pv[0] ? describeMove(pos, anyToMove(pos, second.pv[0])!).san : undefined;
      return other && asGoodAs(fen, second!, other, best) ? no(`${next} is called the only move, but ${other} is about as good`) : { ok: true };
    }
    if (pos.isEnd()) {
      const won = pos.isCheckmate() && pos.turn !== you;
      const drawn = !pos.isCheckmate();
      return (a.is === 'winning' && won) || (a.is === 'draw' && drawn) ? { ok: true } : no(`the game is over there, and it is not ${a.is === 'draw' ? 'a draw' : 'won'}`);
    }
    const r = await this.o.engine.analyse({ fen, nodes: this.o.nodes(), multipv: 1, pool: 'analysis' });
    const score = r.lines[0]?.score;
    if (!score) return no('the engine gave no line');
    if (a.is === 'draw') return verdictOf(score) === 'draw' ? { ok: true } : no('it is called a draw, and the engine disagrees');
    const chance = pos.turn === you ? winChance(score) : 100 - winChance(score);
    return chance >= WINNING ? { ok: true } : no(`it is called winning, but the engine gives ${Math.round(chance)}% winning chances`);
  }

  /** V3: words[0] about the first position, words[n] after the n-th move, each against the facts of its position and of the move that led there. */
  async sentences(fen: string, moves: string[], words: string[], you: Color): Promise<string[]> {
    const out: string[] = [];
    const line = positionsOf(fen, moves);
    if (!line.ok) return ['the line is not legal'];
    for (const [i, text] of words.entries()) {
      if (!text.trim() || !line.fens[i]) continue;
      const problem = await this.sentence(text, { fen: line.fens[i]!, you, before: i > 0 ? { fen: line.fens[i - 1]!, san: line.sans[i - 1]! } : undefined, next: line.sans[i] });
      if (problem) out.push(problem);
    }
    return out;
  }

  /** The facts a sentence may rest on: the position's, those of the move that led to it, and of the move about to be shown. */
  async factsFor(c: Said): Promise<Fact[]> {
    const by = (f: string): 'owner' | 'opponent' => ((f.split(' ')[1] === 'w') === (c.you === 'white') ? 'owner' : 'opponent');
    const packet = await this.o.facts.packet({ fen: c.fen, you: c.you, deep: true, lastMove: c.before ? { san: c.before.san, by: by(c.before.fen), fenBefore: c.before.fen } : undefined });
    const facts = new Map(packet.facts.map((f) => [f.id, f]));
    for (const m of [c.before, c.next ? { fen: c.fen, san: c.next } : undefined]) {
      if (!m) continue;
      const r = await this.o.facts.checkMove(m.fen, m.san, c.you);
      if (r.legal) for (const f of r.facts) facts.set(f.id, f);
    }
    return [...facts.values()];
  }

  private async sentence(text: string, c: Said): Promise<string | null> {
    const facts = await this.factsFor(c);
    const v = validateSay(
      { kind: 'explain', text, claims: facts.map((f) => f.id) },
      { fen: c.fen, alsoFens: c.before ? [c.before.fen] : [], you: c.you, fact: this.o.facts.fact, budgetSentences: 3, canAnswer: true, vocabulary: this.o.vocabulary(), ladder: this.o.ladder, lastMove: c.before ? { san: c.before.san, baseFen: c.before.fen } : undefined },
    );
    return v.ok ? null : `"${text}": ${v.problems.map((x) => x.message).join(' ')}`;
  }

  /** A problem written for the lesson: the puzzle gates, or, where several moves carry the idea, each move sound. */
  private async problem(p: LessonProblem, l: Lesson): Promise<{ item: ContentItem<ProblemBody>; v2: string[]; v3: string[] }> {
    const puzzle = problemPuzzle(p, l.motif);
    const you = parsePosition(p.fen)!.turn;
    const v2: string[] = [];
    if (p.free) {
      for (const san of [p.solution[0]!, ...(p.accepted ?? [])]) {
        const drop = await this.drop(p.fen, san, you);
        if (drop > MAX_DROP) v2.push(`${san} is accepted, but it gives up ${drop.toFixed(1)} points of winning chances`);
      }
    } else {
      const r = await this.o.content.gateV2(puzzle);
      if (r.result === 'fail') v2.push(r.detail ?? 'the solution is not the only good move');
    }
    const words = await this.o.content.gateV3(puzzle);
    const v3 = words.result === 'fail' ? [words.detail ?? 'the explanation is not backed by the facts'] : [];
    // the question is checked too: it may point at nothing the board does not show, and it must not name the answer
    const packet = await this.o.facts.packet({ fen: p.fen, you, deep: true });
    const ask = validateSay({ kind: 'question', text: p.ask, claims: packet.facts.map((f) => f.id) }, { fen: p.fen, you, fact: this.o.facts.fact, budgetSentences: 3, canAnswer: true, vocabulary: this.o.vocabulary(), ladder: this.o.ladder });
    if (!ask.ok) v3.push(`"${p.ask}": ${ask.problems.map((x) => x.message).join(' ')}`);
    if (p.ask.includes('{m:')) v3.push(`"${p.ask}": the question names a move`);
    const base = this.envelope<ProblemBody>('lesson_problem', { ...puzzle, free: p.free, ask: p.ask }, l.id, l.band);
    return { item: this.finish(base, [{ gate: 'V1', result: 'pass' }, result('V2', v2), result('V3', v3)]), v2, v3 };
  }
}
