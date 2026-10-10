# Sentence check eval set

`pairs.jsonl` is **synthetic**. Its 48 pairs are built by construction from the UI fixture's library (`buildPairs` in src/lib/evals/judge-eval.ts), and every `origin` starts with `synthetic:`:

- **supports**: an answer's own sentence against its own passage.
- **contradicts**: the same sentence with a number changed.
- **says_nothing**: the sentence against an unrelated passage.

No person labeled them. It exists so CI scores the sentence check until Connor's labeled set (Settings › System › Check accuracy) replaces it.

Its scores never raise the `judge` floors in `evals/floors.json` (D-187). Only reads of person-labeled pairs do.

`reads.json` holds the reads `scripts/eval-judge.ts --pairs evals/judge/pairs.jsonl` stored, which `npm run eval:ci` re-colours at today's citation line.
