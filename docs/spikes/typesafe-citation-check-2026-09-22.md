# Spike: TypeSafe Jev citation check on Saskatchewan answers

Date: 2026-09-21 (Monday night). Run by the coordinator after three Opus subagent attempts died on server-side API errors (529, 500, 500). Plan reference: §5d "Spike first". Script: `src/lib/ai-gateway/spike/citation-check.ts` (`npx tsx`, key from `.env`, TypeSafe only); deleted 2026-09-22 as dead code, recoverable with `git show 7f40ab4:src/lib/ai-gateway/spike/citation-check.ts`.

## Recommendation

**Build the `typesafe` judge adapter on Jev and make it the default when `TYPESAFE_API_KEY` is present.** Keep the `llm-fallback` adapter for machines without a key. Starting thresholds for the citation check, all pending tuning and all in `src/config/policy.ts`:

| Confidence | Chip | Routing |
|---|---|---|
| >= 0.80 | green "supported" / red "contradicted" / amber "no support" per choice | auto-label |
| 0.50–0.79 | amber "check" | human reads the source |
| < 0.50 | amber "unclear" | human reads the source; the drafter's claim is shown as unverified |

## What was tested

Five TSI Canada answers from `RFP-26-26 Appendix E - Response Form Final.xlsx` (sheet / cell): Mandatory Requirements F4 (5 years' experience, services), Mandatory Requirements F5 (licensed in all jurisdictions), Experience and Qualifications E4 (brief description), Privacy & Security F4 (RBAC), Privacy & Security F5 (MFA). Claims were split by hand into 15 (claim, source passage) pairs. Source passages came from five library-doc entries (Responsive export content, TSI Canada company profile, TSI corporate overview, TSI office list, ARM security description, taxpayer-data protection tools), trimmed to about 700 characters. Two of the passages describe TSI (US) rather than TSI Canada on purpose, to see how Jev treats a different entity.

Each pair asked two questions in one request: a `choice` (supports / contradicts / says_nothing, the cookbook's framing) and a `noul` ("Does the source passage support the claim?").

## Results

| id | answer | source | expected | Jev choice | conf | noul | ms | call |
|---|---|---|---|---|---|---|---|---|
| 1a | Mandatory F4 | TSI Canada profile | supports | supports | 1.00 | 0.98 | 368 | right |
| 1b | Mandatory F4 | TSI office list | says_nothing | says_nothing | 0.98 | 0.02 | 251 | right |
| 1c | Mandatory F4 | TSI Canada profile | supports | supports | 0.90 | 0.84 | 130 | right |
| 1d | Mandatory F4 | TSI corporate overview (founded 1970) | arguable | contradicts | 0.71 | 0.04 | 149 | arguable, sensible |
| 2a | Mandatory F5 | TSI Canada profile | supports | supports | 1.00 | 0.97 | 200 | right |
| 3a | Experience E4 | TSI office list (10,000 employees) | arguable | says_nothing | 0.95 | 0.03 | 132 | arguable, sensible |
| 3b | Experience E4 | TSI Canada profile | says_nothing | says_nothing | 1.00 | 0.03 | 117 | right |
| 3c | Experience E4 | TSI Canada profile | supports | supports | 0.88 | 0.86 | 156 | right |
| 4a | Privacy F4 | ARM security | supports | supports | 1.00 | 0.83 | 146 | right |
| 4b | Privacy F4 | ARM security | says_nothing | says_nothing | 0.97 | 0.17 | 140 | right |
| 4c | Privacy F4 | ARM security | supports | supports | 1.00 | 0.99 | 151 | right |
| 5a | Privacy F5 | taxpayer-data tools | arguable | says_nothing | 0.15 | 0.31 | 144 | arguable; low confidence is the right signal |
| 5b | Privacy F5 | taxpayer-data tools | says_nothing | contradicts | 0.84 | 0.03 | 177 | wrong by my label; defensible (source names a different MFA mechanism) |
| 5c | Privacy F5 | taxpayer-data tools | contradicts | contradicts | 0.99 | 0.01 | 107 | right |
| 5d | Privacy F5 | taxpayer-data tools | supports | supports | 1.00 | 0.98 | 147 | right |

Model `jev-1.13.0`. 15 calls, 11 right of 12 scored, 3 arguable. Median 147 ms, max 368 ms (first call). Tokens: 8,093 in, 941 out across all 15.

Notes on the interesting rows:
- 1d: "TSI Canada dates to 1964" against a TSI corporate passage saying "founded in 1970". Jev said contradicts at 0.71. A human would say the passage is about the parent company, so "says nothing". Confidence under 0.8 routes it to a human, which is the right outcome.
- 3a: "190 people in Toronto and Montreal" against "more than 10,000 employees" (TSI). Jev said says_nothing at 0.95, treating the entities as different. Reasonable; it means the number check, not the citation check, has to catch entity mismatches on numbers.
- 5a: MFA "enforced for users accessing client data" against a passage about two-factor for remote users. Probabilities 0.42 / 0.43 / 0.15. Jev refused to be confident. Correct behaviour.
- 5b: the only miss by my label. The source describes grid-card two-factor; the claim describes email/SMS codes. "Contradicts" is a fair reading. The library content is also stale relative to the 2026 answer, which is itself a finding for the trust-status flag.
- `noul` agreed with the `choice` direction on every row. One `choice` question is enough per pair; `noul` adds nothing here.

## SDK shape that worked (`@typesafe-ai/sdk` 0.6.0)

```ts
import { TypeSafeClient, choice, noul, score } from "@typesafe-ai/sdk";
const client = new TypeSafeClient({ timeout: 30_000 }); // apiKey defaults to env TYPESAFE_API_KEY
const res = await client.systemOne({
  state: { claim, source_passage },              // any JSON; only the fields the questions need
  questions: {
    relation: choice("How does the source passage relate to the claim?", { supports: "...", contradicts: "...", says_nothing: "..." }),
    supports: noul("Does the source passage support the claim?"),
  },
  // model?: string  -> defaults to the account default (jev-1.13.0 tonight)
});
res.answers.relation.choice; res.answers.relation.confidence; res.answers.relation.probabilities;  // ChoiceResponse
res.answers.supports.noul;                                                                        // NoulResponse: probability of true
res.usage.input_tokens; res.usage.output_tokens; res.model;
// score(instructions, [label0, label1, ...]) -> ScoreResponse { score, confidence, probabilities, legend }
```
Errors are typed (`AuthenticationError`, `RateLimitError`, `APITimeoutError`, ...). Env names: `TYPESAFE_API_KEY`, `TYPESAFE_BASE_URL`, `TYPESAFE_DEFAULT_MODEL`. Node 20+.

## Implications for the gateway `judge`

1. Map the contract's `noul` -> `noul()`, `choice` -> `choice()` with option descriptions, `score` -> `score()` with the scale labels as criteria. `ChoiceResponse.confidence` maps to the contract's `calibrated: true` probability.
2. One `systemOne` request per state can carry several independent questions; the gateway should batch questions over the same state.
3. Record `res.model` as `model_id`, tokens into `ai_runs`. Cost is unknown from the response; use `TYPESAFE_PRICE_PER_CALL_USD` if set, else null.
4. Citation check per draft claim: one `choice` question, threshold from `policy.drafting.citation_check_accept` (0.8).
5. The entity-mismatch case (3a) means the number check must run on every numeric claim regardless of citation verdict.
