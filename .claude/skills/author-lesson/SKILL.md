---
name: author-lesson
description: Build-time skill for a terminal session (not the live coach) - writes a lesson or a model game for the Lessons tab in the template of content/lessons.json and content/model-games.json, choosing positions from the puzzle database or known games, with every sentence written from the checked facts, then runs the gates over it. Use when asked to write, add or fix a lesson or a model game.
---
# author-lesson: a lesson that proves itself

**For:** the Lessons tab (F1) and the model games (F5). CONTENT §8, COACH §8.

**The rule (D33):** you choose the topic and phrase what the facts say. You never supply a move, a
verdict or a reason of your own: a claim about a position is an *assertion* the rules or the engine
confirm, and a sentence stands only when V3 finds the fact behind it.

## A lesson's shape (gate V8)

1. One or more `worked_example` steps: a position, its line, `words[0]` about the first position and
   `words[n]` after the n-th move ("" where there is nothing to say), and `assert`. A move shown as a
   mistake is listed in `wrong` (its index): the engine must call it one. The words are said to the
   side that moves first.
2. A `matching_problem`: the same idea, tried once, with the lesson's own question (`ask`, naming no
   move) and `explanation`. When several moves carry the idea, `free: true` and all of them in
   `accepted`: each must be sound (at most 4 points of winning chances given up).
3. A `theme_set` from the puzzle database (`themes`, a rating range, a count), then a `mixed_set` of
   at least two themes. For an ending, one `endgame` step instead: a topic of the Endgames tab and how
   many of its positions to solve.

One idea a lesson, at most three short sentences a text, `needs` only lessons that come before it.
`habit` is the step of the thinking routine it trains, `motif` the puzzle theme.

## Steps

1. Find a position: `node tools/lesson.ts find <theme> <from> <to> 20` lists clean, popular puzzles.
   Prefer few pieces and one clear idea. For a model game, a short public-domain game (25 moves at
   most); never a course's or a book's own notes.
2. Read what may be said: `node tools/lesson.ts facts "<FEN>" "<moves>"` (`start` for the starting
   position; `"@file"` for many at once; `--as black` for whose side the words are on). Each `Why:` is
   the app's own reason.
3. Write the entry in `content/lessons.json` (in teaching order) or `content/model-games.json`. Moves
   and squares only as tokens (`{m:Nf3}`, `{sq:e5}`). Words such as fork, pin, stalemate, threat, wins
   or mate need that very fact at that position; otherwise say what is seen ("the piece behind it").
   A square token must be one a piece stands on or can reach.
4. `node tools/lesson.ts check <id> --cache <file in the scratchpad>`: every gate. The cache keeps the
   engine's answers, so a second check after a change of words takes seconds.
5. Fix what failed, from the facts. An assertion the engine denies means the example is wrong, not the
   engine: choose another position.
6. `npm test` (the shipped lessons' own test), and the app gates the entry again by itself when it
   next starts.

## Don't

- Don't loosen a gate, or drop an assertion to make a lesson pass.
- Don't write about what a player "wanted" or "saw": only what the move does.
- Don't take positions, notes or an order of lessons from a course or a book (`data/courses/`).
