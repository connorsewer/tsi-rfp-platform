# Opportunity radar

Roadmap item L. It was deferred until Microsoft Entra sign-in. Connor asked for it to be designed now, and for the parts that don't need Entra to be built.

## What it's for

Nikki's team should see whether an incoming opportunity is worth pursuing before anyone spends time on it. The app already holds most of the answer. It has every past bid from the Zoho import and the app's own outcomes, why each loss happened (D-033, D-040, D-043), and which library answers each shipped questionnaire cited. The radar puts that where the triage decision is made, so nobody has to open Insights or Decide's similar past bids to find it. That's the step it removes.

## What it shows

One line, next to the decision it informs:

> **Past bids like this:** Unity Health 1 won, 0 lost · ARM RFPs 4 won, 6 lost, losses most often on price (4 of 6) · library answers backed 71% of 84 questions on past ARM RFPs.

- **Like this means what Decide means.** The pool is the past bids Decide's Similar past bids list (D-108) would count: `similarity` in `lib/outcomes/similar.ts`, same buyer or same line of business (an intake item has no questions yet to share). The groups below only narrow that pool.
- **Same client.** Past bids with the same buyer, matched the way the list matches them (`clientKey`: case, punctuation and words like "Inc." ignored).
- **Closest peers.** The most specific group inside the line of business that has at least 3 decided bids, tried in this order: line and sector (only when Zoho carries a sector), line and RFP type, then the line alone. When no group reaches 3, the one with the most history is used. An RFP type of Other says nothing about the work, so it doesn't form a group. There is no entity-only or type-only group: either would reach bids the list doesn't count.
- **Wins and losses count reconciled outcomes only.** An outcome counts when the app and Zoho agree: aligned, written by the Zoho import (Zoho's own record), or a mismatch that a person resolved (rule 12). An outcome still waiting on Zoho, or an open mismatch, doesn't count. Only wins and losses count. The tooltip says so, in the same words as the list's footnote. It's one rule, `countedOutcomes` in `lib/outcomes/outcomes.ts`, and Decide's similar bids and the plan's win themes read it too, through `countedBids`. The portfolio win rate on Insights still counts every recorded outcome until Connor decides (STATUS, open item).
- **What the losses were on.** Themes come from the losses in the client and peer groups. The line names one only when at least 2 losses share it, and never names "other". When two themes tie, it names both. Themes use the existing readers: ticked themes count as they are, and the free text goes through the keyword rules.
- **How much the library backs.** Past questionnaires of the same kind that went out (submitted, awaiting outcome, won or lost) and were answered in the app. The share is the fraction of their questions whose latest answer cites a library answer that is still in use (not superseded, archived or rejected). The line shows it only once the group holds 10 or more questions. RFPs imported from Zoho have no questions, so they drop out. Early on this part will often be missing, and it grows as bids go out through the app.

When there is nothing to say, the line isn't shown. It uses no verdict color: a track record isn't an evidence verdict (DESIGN.md, governance hues), and the page's existing verdict chips stay the only colored marks.

## Where it shows

No new page, no new Today act, no new nav.

| Place | Form | Why there |
|---|---|---|
| Intake decision form (Intake detail, and Today's intake step, which share `IntakeDecisionFields`) | The full line under "Outcome" | The triage decision is made here: convert, route, park or close. |
| Intake list, "System read" cell | "Past bids: ARM RFPs 4 won, 6 lost", with the full line on hover | Nikki can scan the queue and see which items are worth opening first. |

It's left off addenda, since they belong to an RFP already, and off duplicates, closed items, decided items and unread items. Before the classifier runs, an item has no line of business to read against.

Decide doesn't show the line. Its Similar past bids list (D-108) is the same read in full, with the same pool and the same counting, so a line above it would say the same thing twice. That holds before a package exists too, since the list shows then.

## Deterministic vs. model-read

| Part | How |
|---|---|
| Client, peer groups, win/loss counts | Deterministic. Row matching over `rfp_opportunities`, `outcome_records` and the resolution events. |
| Top loss theme | Deterministic (ticked themes plus keyword rules, D-033/D-043). Opening a page never makes a call (D-06). |
| Library share | Deterministic. Question requirements, latest `response_items`, and `content_items.trust_status`. |
| Line of business, RFP type, Canada on an intake item | These come from the intake read that already happened on arrival (AI-TASK-001 plus Jev, D-035). The radar reads what's stored and calls nothing. |

It makes no paid model call and no network call, writes nothing and needs no schema change. `src/lib/radar/fit.ts` holds the pure logic, `src/lib/radar/history.ts` the database reads, and `src/components/radar/fit-line.tsx` the one line.

The thresholds (3 peer bids, 2 losses for a theme, 10 questions for a library share) are module constants in `fit.ts`, not `policy.ts` values. They shape what the line says and decide nothing. `policy.ts` is a shared contract, and it holds acceptance lines and SLAs, not display thresholds. If Nikki wants to tune them, they move to `policy.decision` with coordinator approval.

## Later phases

### Phase 2: watching public portals (built, D-143)

Built as D-143: SAM.gov, CanadaBuys, the NYC City Record and (D-146) Quebec's SEAO are read each morning once a person starts the watch in Settings › System, and matching notices land in Intake with a package saying why each came in. The research on which portals to watch is in `/mnt/project-files/buyer-portals/`. The original design follows.

Rule 8 permits reading a public procurement portal (MERX, Bonfire, SAM.gov, state portals), because rule 8 forbids only sending. The shape:

- A scheduled job reads saved searches per portal. Each new notice lands in Intake as `portal_notification` through the existing `importEmail`-style path, with duplicate matching (subject, issuer, checksum) and the arrival read (AI-TASK-001 plus Jev, fast tier, capped by the spend ceiling). The fit line then shows on it like any other item.
- **Batch, not drip.** One run a day, before Nikki's morning. Today keeps its single "Review N intake items" act, with no new act per notice.
- Before building: which portals TSI actually bids from (from Zoho's source field, if Nikki adds one), each portal's terms of use for automated reads, and credentials for portals behind a login. Those go in Railway variables and are never stored in the repo.
- Nothing is built now. No fetch code, no scheduler.

### Phase 3: needs Entra

- **The shared RFP mailbox through Microsoft Graph.** Portal notices and forwards already arrive there. `lib/intake/mailbox/sources.ts` has the Graph source behind the same interface as the folder of .eml files, and it waits on the Entra app registration. Once it's granted, every notice reads on arrival and carries the fit line.
- **SharePoint and OneDrive.** Past packages and submitted responses that were never loaded into the app would widen the library share to bids that weren't answered here, and would let the radar match a new notice against the documents of the last bid for the same client.
- **Per-person sign-in.** "Past bids like this" can then name who led the similar wins. Radar reads could also be tuned per viewer, for example a line of business an owner cares about. That waits because the app has one demo actor today.

### Not planned

- A radar page or dashboard. Insights already carries the portfolio view.
- A fit score or a pursue/no-pursue suggestion from the radar. The decision package (AI-TASK-006) makes the suggestion, and the radar is evidence beside it. A second recommender would compete with it.
- Alerts. A strong fit doesn't page anyone. It sits on the item, where the person triaging will see it.

## Open questions for Nikki

- Is 3 bids the right floor for naming a peer group? The Zoho history is deep for ARM and thin elsewhere.
- Does Zoho have, or could it have, a Sector or Industry column? The radar reads one if the export carries it (`Sector`, `Industry`, `Vertical` or `Client Sector`).
- Should passes count? "Passed 4 times before" is a signal too. It's left out so the line stays about results.
