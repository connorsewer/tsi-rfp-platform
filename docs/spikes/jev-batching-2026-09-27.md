# Jev batching, measured (Jev audit step 6, 2026-09-27)

Question: can reads that share a state go to Jev as one request with several questions, without moving the answers the policy lines compare?

Live Jev (jev-1.13.0), hand-made pairs, each read alone and then together.

## Coverage and commits-TSI on one requirement and draft: batched

12 requirement and draft pairs (complete, missing an item, off-topic; fees, breach notice, insurance, history, training, org chart, QA credits, reporting). Each answer read together landed within 0.06 of its read alone, most within 0.02, and no read crossed its line. Shipped: `draftCheck` in `src/lib/review/binding.ts`. Stored reads made before the change still count for the review queue.

## Several sentences against one source passage: not batched

Clear cases agreed: 14 of 14 sentences (plain support, a wrong number, a claim the passage doesn't mention) matched, within 0.01.

Borderline cases did not. On 18 sentences that paraphrase, round, generalize or stretch the passage, 17 matched on the top choice, but the batched read leaned toward "supports":

| Sentence | Alone | Together |
|---|---|---|
| TSI guarantees an average speed of answer of 42 seconds (passage: it was 42 seconds in 2024) | supports 0.52 | supports 0.80 |
| All data is encrypted (passage: client data, at rest and in transit) | supports 0.69 | supports 0.99 |
| TSI operates seven days a week (passage: Monday to Saturday) | contradicts 1.00 | contradicts 0.69 |
| Collectors must score at least 85% to stay on the floor (passage: below 85% for two months are retrained) | contradicts 0.64 | supports 0.84 |

Those are the reads that matter most: an overstated sentence shown green is the costly mistake (the wrong-green share the citation line is held to). So sentence checks stay one pair per request. Revisit with labelled borderline pairs from Settings › Check accuracy, if the number of requests ever matters more than this.

Price is $0.042 per million input tokens, so batching buys latency and room under the daily cap, not money.
