# Evals

Three measurements from phase 2 of the AI plan (D-095), plus the retrieval test (D-080, `scripts/eval-retrieval.ts`). None of them changes the app's data. Results go to `data/evals/`, which git ignores.

| What it measures | Run | Costs |
|---|---|---|
| How much of an RFP extraction finds | `npx tsx scripts/eval-extraction.ts` | Nothing. `--live --cap <usd>` pays for windows not stored yet |
| How often the sentence check agrees with a person | `npx tsx scripts/eval-judge.ts` | One Jev read per pair. Reads made before are reused |
| Where each judged policy line sits | `npx tsx scripts/eval-policy-lines.ts` | Nothing |

## Extraction recall

Each folder under `evals/extraction/` is one RFP: its files (.pdf, .docx, .xlsx, .txt) and a `labels.json`. The eval reads the files with the app's own readers and runs requirement extraction on them. Then it reports:

- **recall**: the share of labeled requirements it found
- **mandatory** and **forms**: the same share for the pass/fail requirements and for the forms to submit
- **precision**: the share of extracted rows that are a labeled requirement
- what each RFP missed, and the rows that match no label

Today's cases:

| Case | What it is |
|---|---|
| `maple-ridge-117` | Made-up RFP, a .txt solicitation and a 10-question workbook |
| `maple-ridge-118-planted-line` | The same RFP with a line addressed to AI readers inside 4.3 |
| `regina-41` | Made-up RFP in one Word file, the one `testing/ai-test-guide.md` walks through |
| `sgi-26-26` | SGI's 84 Appendix E rows, rebuilt from the demo snapshot into a workbook. Rows over 300 characters were cut there |

**Stored outputs.** A model's output for each extraction window is saved under the case's `replays/`, named by the prompt's hash. Every later run reads it back for free. When the prompt or the files change, the hash changes. The eval then lists that window as not stored and gives an estimate, and it doesn't score the case. To fill the missing windows:

```
npx tsx scripts/eval-extraction.ts --live --cap 0.50
```

The cap and the estimate print before the first call. A window that would take the run past the cap is left for the next run. The calls use the fast tier that `AI_DEFAULT_PROVIDER` picks, on a scratch database, so they don't show up in the app's spend. Commit the new `replays/` files so the next run is free. `--case regina-41` runs one case. `--stub` runs the rule-based stand-in, which checks the harness and says nothing about extraction.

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
- `mandatory`: a pass/fail requirement.
- `form`: a document or form to submit. It is found among the requirements or among the required artifacts.
- `optional`: a line the extractor may list or leave out, like a date or context. It doesn't count either way.
- `files`: optional. A workbook counts as the questionnaire and anything else as the solicitation.

4. Run `npx tsx scripts/eval-extraction.ts --case <short-name> --live --cap 0.25`. Read the misses and extras. Some are the extractor's. Some are labels to fix: reword the label, or mark it optional.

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

A number under its floor in `evals/floors.json` fails the build. The floors are starting points; raise them once real scores are in.

Filling the stored outputs needs a key and calls that can run past 30 seconds, so run it on a Mac, not the cloud:

```
npx tsx scripts/eval-extraction.ts --live --cap 0.25
git add evals/extraction/*/replays
```

For the sentence check, Measure in the app, click Download reads and commit the file as `evals/judge/reads.json` (or copy the `judge-eval-<time>.json` that scripts/eval-judge.ts writes).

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
