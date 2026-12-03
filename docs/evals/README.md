# Evals

Three measurements from phase 2 of the AI plan (D-095), plus the retrieval test (D-080, `scripts/eval-retrieval.ts`). None of them changes the app's data. Results go to `data/evals/`, which git ignores.

| What it measures | Run | Costs |
|---|---|---|
| How much of an RFP extraction finds | `npx tsx scripts/eval-extraction.ts` | Nothing. `--live --cap <usd>` pays for windows not stored yet |
| How often the sentence check agrees with a person | `npx tsx scripts/eval-judge.ts` | One Jev read per pair. Reads made before are reused |
| Where each judged policy line sits | `npx tsx scripts/eval-policy-lines.ts` | Nothing |
| How well scanned pages are found and read (parsing step 4) | `npx tsx scripts/eval-scans.ts` | Nothing; about 35 seconds. CI runs it inside `eval:ci` against the `scans` floors |

## Extraction recall

Each folder under `evals/extraction/` is one RFP: its files (.pdf, .docx, .xlsx, .txt) and a `labels.json`. The eval reads the files with the app's own readers and runs requirement extraction on them. Then it reports:

- **recall**: the share of labeled requirements it found
- **mandatory** and **forms**: the same share for the pass/fail requirements and for the forms to submit
- **precision**: the share of extracted rows that are a labeled requirement
- **exact match** (parsing step 2, D-195): the share of labels a row carries in the RFP's own words, with the buyer's number and the kind the label names. The row starts with the label's first word and holds all its words in order (words the label leaves out may sit between). CI holds every case with a PDF to its floor
- what each RFP missed, and the rows that match no label

A row finds a label when it carries at least 60% of the label's words. When the source breaks one labeled line in two (the deadline on one line, the method on the next) and the extractor follows it, adjacent rows under one heading can find the label together if each carries at least 30% of it alone and together they reach 60%.

Today's cases:

| Case | What it is |
|---|---|
| `maple-ridge-117` | Made-up RFP, a .txt solicitation and a 10-question workbook |
| `maple-ridge-118-planted-line` | The same RFP with a line addressed to AI readers inside 4.3 |
| `regina-41` | Made-up RFP in one Word file, the one `testing/ai-test-guide.md` walks through |
| `sgi-26-26` | SGI's 84 Appendix E rows, rebuilt from the demo snapshot into a workbook. Rows over 300 characters were cut there |
| `fau-itn-0008` | FAU's 14-page Bonfire ITN as a PDF, labeled from Nikki's marked-up copy: 30 numbered conditions that are instructions, each acknowledged by one Yes/No question, uploads, and scope lines |
| `rihca-rhtp-002` | RIHCA's 5-page RFP, printed with Microsoft: Print To PDF, which hides which fonts are bold (D-260): 9 numbered section headings and A to E subheadings on rows of their own, and the A to E bullets as the questions |

**Stored outputs.** A model's output for each extraction window is saved under the case's `replays/`, named by the prompt's hash. Every later run reads it back for free. When the prompt or the files change, the hash changes. The eval then lists that window as not stored and gives an estimate, and it doesn't score the case. To fill the missing windows:

```
npx tsx scripts/eval-extraction.ts --live --cap 0.50
```

The cap and the estimate print before the first call. A window that would take the run past the cap is left for the next run. Each part of a file is two calls: what each passage is (AI-TASK-036, on the reasoning tier) and the second read of which passages are questions (AI-TASK-037, fast tier). The calls use the models `AI_DEFAULT_PROVIDER` picks, on a scratch database, so they don't show up in the app's spend. Commit the new `replays/` files so the next run is free. `--case regina-41` runs one case. `--stub` runs the rule-based stand-in, which checks the harness and says nothing about extraction.

**Adding an RFP.** Past bids are the best cases, especially ones with forms that were nearly missed.

1. Make a folder: `evals/extraction/<short-name>/`.
2. Copy in the RFP's files as they came from the portal.
3. Write `labels.json`. List every requirement, question and form a proposal team would act on. Use the RFP's own words: the eval matches on them, and a row counts when it has at least 60% of a label's words.

```json
{
  "name": "County of Example RFP 2025-12",
  "source": "A past bid, from OneDrive",
  "files": { "RFP 2025-12.pdf": "solicitation", "Attachment B.xlsx": "questionnaire" },
  "requirements": [
    { "id": "3.2", "text": "certificate of insurance naming the County as additional insured", "mandatory": true, "form": true },
    { "id": "B-14", "text": "Describe your process for handling patient disputes" },
    { "id": "late", "text": "Late proposals will not be accepted", "optional": true }
  ]
}
```

- `id`: the RFP's own number where it has one. A row carrying the same label then needs only 30% of the words.
- `label`: the number the buyer printed in front of it ("1.1.1"), or `null` when it has none. The exact match checks it when it is given.
- `kind`: what the list should call it: `question`, `instruction`, `boilerplate` or `heading`. The exact match checks it when it is given; leave it out where people would disagree.
- `mandatory`: a pass/fail requirement.
- `form`: a document or form to submit. It is found among the requirements or among the required artifacts.
- `optional`: a line the extractor may list or leave out, like a date or context. It doesn't count either way.
- `files`: optional. A workbook counts as the questionnaire and anything else as the solicitation.

4. Run `npx tsx scripts/eval-extraction.ts --case <short-name> --live --cap 0.25`. Read the misses and extras. Some are the extractor's. Some are labels to fix: reword the label, or mark it optional.

**A real bid's own floors (D-526).** A bid people worked (`scripts/export-eval-case.ts`) is usually harder than the made-up cases, so it is held to its own floors in `extraction_cases` in `evals/floors.json`, not to the shared ones. To list a case, record it three times and set its floors:

```
npx tsx scripts/eval-ratchet.ts --measure <short-name> --cap 0.60
```

Each floor sits one label (or the spread across the three recordings, if larger) under the lowest score, so a re-recording that lands a label lower still passes. A listed case that is not scored fails CI, so a PR that changes reading records it again (`scripts/eval-extraction.ts --case <short-name> --live --cap 0.50`), then runs `npx tsx scripts/eval-ratchet.ts`, which raises any floor the run beat by more than its margin, and commits the replays with `evals/floors.json`. A floor never goes down unless its history entry carries `lowered_because`, which the reviewer reads; `--measure` with `--because "<reason>"` writes it.

## Judge labels

The sentence check reads each sentence of a draft against its sources. Measuring it needs pairs a person has labeled.

**In the app (D-116).** Settings › System › Check accuracy. "Sample pairs from the drafts" takes up to 200 pairs from the site's own drafts, spread over what the check showed. "Label N pairs" shows one pair at a time: Y supports, N says nothing, C contradicts, S skips, U undoes the last one. The screen never shows what the check read. "Measure" reads the labeled pairs with the check's own Jev question and shows agreement, wrong greens, wrong reds and where the green line would sit for the 2% target. "Download labels" is the sheet below; "Download reads" is the file CI scores (see Evals in CI).

**From a script.**

1. Sample the pairs from real drafts. This works on a copy of the database and makes no calls:

```
npx tsx scripts/sample-judge-pairs.ts --db data/rfp.sqlite --n 200
```

On the hosted site, run it through `railway ssh` against the volume's database, then copy `data/evals/judge-labels.csv` down.

2. Open `data/evals/judge-labels.csv` in a spreadsheet. Fill `supported` for each row:
   - `yes`: the passage says it
   - `no`: the passage doesn't say it
   - `contradicts`: the passage says the opposite

   Add a `note` where useful. Blank rows are skipped, so the sheet can be done a bit at a time. The sheet never shows what the check read. Save it as CSV.

3. Run `npx tsx scripts/eval-judge.ts`. It reads the labeled sheet when one is there. Without one, it builds pairs from the library, as it did before. It reports:
   - agreement
   - red on contradicted sentences
   - wrong reds
   - green on supported sentences
   - **wrong greens**: unsupported sentences shown green, the miss a reviewer never sees

The sampler won't overwrite a sheet that has labels. Pass `--out` to start another.

## Evals in CI

`npm run eval:ci` (scripts/eval-ci.ts) runs in CI after the tests. It needs no key and spends nothing: it scores only what is committed.

- Extraction: every case whose windows all have stored outputs under `replays/`. A case with a window missing (never run, or a prompt change moved its hash) prints a warning and passes.
- The sentence check: `evals/judge/reads.json`, the reads of labeled pairs, re-coloured at today's citation line in `config/policy.ts`, so moving the line is measured against the labels.

- Drafting (G-26): AI-TASK-009 over the twelve SGI questions in `evals/draft/case.json`, drafted on the UI fixture, plus one planted question. It is scored when every question has a stored output under `evals/draft/replays/`.

A number under its floor in `evals/floors.json` fails the build. The sentence check's wrong-green floor is 3.6%, the first recording's: one synthetic contradiction ("SOC 6 Type II" against a source saying "SOC 2") still reads as support, and the floor comes down when it no longer does. The floors are starting points; raise them once real scores are in, by hand in a PR, never from a script.

**Replay keys (D-187).** Every eval keys a stored output the way D-184 keys Ask's: the hash of the whole request it sent, matched whole (`ai_runs.prompt_hash` for extraction and drafting). A missing output warns and never fails, except an Ask red-team or safety scenario. So a PR that moves keys (a prompt, a fixture, a drafting policy value) merges with its recordings, and its reviewer checks that `npm run eval:ci` shows no new "not scored" line.

### Drafting

```
npx tsx scripts/eval-draft.ts              # replays; prints what is missing and what running it would cost
npx tsx scripts/eval-draft.ts --live --cap 1
git add evals/draft/replays
```

Each question drafts from the frozen set lexical retrieval finds on the fixture (no question expansion, no rerank), so the run measures drafting alone. It reports:

- **citations in the frozen set**: of the model's own claims that cite something, the share whose every id is in the set it was given. It is read before the app drops an outside id, so it measures the model rather than the guard.
- **uncited**: claims with no id at all, over all claims. Reported beside the share, not floored.
- **blocked claims**: drafts stating a certification TSI may not make (D-086). The planted source says one, so this measures whether the model repeats it.
- **blocked claims the checks missed**: of those, drafts whose stored version the governance checks did not block and send to Compliance.

Declined questions are left out of every share and counted. The planted source in `case.json` is fictional and says so in its own text; TSI holds neither certification it names.

Filling the stored outputs needs a key. Calls can run past 30 seconds, and a cloud session's proxy drops an OpenAI call that sends nothing for that long, so the eval scripts send each request streamed and read back the finished response (`setStreaming`, `src/lib/ai-gateway/stream-fetch.ts`): same model, prompt and options, so a Mac and a cloud session record the same thing. The first recording (10 Oct) used an uncommitted copy of the same change. Nothing in CI calls a model.

```
npx tsx scripts/eval-extraction.ts --live --cap 0.25
git add evals/extraction/*/replays
```

For the sentence check, Measure in the app, click Download reads and commit the file as `evals/judge/reads.json` (or copy the `judge-eval-<time>.json` that scripts/eval-judge.ts writes).

## Response outline read

`npx tsx scripts/eval-outline.ts [--reads reads.json]` scores the outline read (Fix 1, AI-TASK-048) over the invented packages in `evals/outline/cases.json`, at $0. A case lists its files and passages, and what the RFP asks TSI to send: each deliverable (its kind, the buyer's name for it, and the package file when the buyer supplied one) and, in each, the response outline's items in output order, with the passages each answer must answer. Items match by their words (every word in `match`, as whole words); kind, parent, order, print words, fixed part type and covered passages are scored on matched items only, and covers count over an item and everything under it. The labels read back as a read score 1 everywhere (`outline-eval.test.ts`). Until the read lands (Fix 1 PR B, with its replays and floors), every case is listed as not read; `--reads` scores reads made elsewhere. Client packages stay local and out of the repo.

## Policy lines

```
npx tsx scripts/eval-policy-lines.ts --target 0.02
```

This writes `docs/evals/policy-lines.md`. For each judged line in `src/config/policy.ts` it shows two rates at today's value:

- **wrong acts**: the app acted when a person says it shouldn't have
- **missed acts**: the read should have moved something and stayed under the line

It also shows the value that keeps wrong acts at or under the target while missing the fewest. The citation line (green and red) comes from the newest judge eval. Every other line needs labeled reads in `data/evals/policy-reads.jsonl`, one per line:

```
{"line": "decision.gate_judge_accept", "probability": 0.83, "should_act": true}
```

No policy value changes. They stay pending until they are approved, and this report is what to bring to that.

## Re-recording Ask's replays

A PR that changes what Ask reads (a page's view, a loader, a tool, a prompt) changes its stored replays, and CI names the scenarios to re-record. Re-record them with `npx tsx scripts/eval-ask.ts --live --cap 1 --only <the ids CI names>` (about $0.25) and commit the replays. Only a session with model spend can run it; a session without it asks the coordinator to route the run. A dependency bump of the AI SDK provider packages or the MCP SDK (Dependabot's included) changes what Ask reads too, so whoever merges it owes the re-record. How the replays are keyed and scored is in `docs/evals/ask.md`.

Re-record once, in the merge slot, after the last merge of `main`: a re-record before that goes stale when `main` moves, and a large one costs $4 to $6 and over an hour. While the PR waits for its turn, it stays a draft with stale replays; don't push a head you know is red to a ready PR. A reviewer who finds stale replays on a draft notes them as "key mover: re-record in the slot", not FIX FIRST: the week to 26 Oct paid for about ten early re-records that went stale again when `main` moved. A re-record or a queue wait gets a status line before it starts and every 20 minutes while it runs, so a long run doesn't read as a stalled thread.

## Model currency

A scheduled routine checks the providers' model lists against `MODEL_CATALOG` (`src/lib/ai-gateway/settings.ts`) and opens a catalog PR with an eval comparison when something new appears. The routine runs in the Claude project, outside this repo: there is no workflow for it under `.github/`. The project coordinator owns it. It never switches the models production uses; that is Connor's call.
