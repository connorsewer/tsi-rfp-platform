# Library › From RFPs

`/content/inbox` · Library tab "From RFPs", with its count in the tab row.

The page's charter is in `charters.md` (Library: From RFPs). This file says what it holds and how each state reads. The first version of this spec (a proposal inbox grouped by trigger, with a custodian's approve, conditions, return and reject form) was never built that way; D-028, D-156, D-254, D-566 and D-581 shape the page that is.

## Job
Offer each answer the Library does not have yet, so a person adds it, updates the close entry with it, or dismisses it. Nothing enters on its own. Who reaches it is one sentence, `FROM_RFPS_SENTENCE` in `src/lib/library/from-rfps.ts`, which the empty state and Help read: "From RFPs lists answers the Library does not have yet: answers from sent bids, once the receipt is recorded, and expert replies."

## Regions, in order
| Region | What | Source |
|---|---|---|
| Title row | "From RFPs", the count line ("2 answers to decide · 1 figure to update"), More: "Compare edits" first (a writer's), then the downloads only while the page lists something; one menu, no other button (D-618) | `libraryInbox`, `editProposals`, `factEdits` |
| Sent bids to add | Bids sent since the Library was seeded with no proposal added and no receipt; Add the proposal, Skip (D-566) | `sentBidsToAdd` |
| Other people's approvals | A batch per person and RFP the viewer can confirm | `othersApprovals` |
| Facts to update | Answers that state a registry fact differently, with the edit that fixes each (D-123) | `factEdits` |
| Repeated edits | Edits people made to an entry's words on more than one RFP | `editProposals` |
| Answers to decide | One card per RFP or added proposal, its rows in the bid's order; the band holds the name and "Select all", no count (the facts line counts), and the name keeps the full row where both do not fit (D-618); Add to library, Update the entry, Dismiss | `libraryInbox` |
| Taken from RFPs | What the Library took on its own from owners' approvals, with Take back (D-226) | `takenFromRfps` |
| Loop health | How the way back into the Library is running | `loopHealth` |

## States
| State | What renders |
|---|---|
| Empty, a receipt waits | "Nothing waiting." then "<bid> has 2 approved answers that join when its receipt is recorded." (and "and 1 more bid waits the same way." when more do), and one act: "Record the receipt", to that bid's Submit page. A bid counts when its receipt is Today's next step (`receiptIsNext`: marked sent, or open past its deadline) and it has approved answers, latest due first (`approvalsAwaitingReceipt`, D-581). Closed, no-bid, withdrawn and undated bids are never named. |
| Empty, nothing waits | "Nothing waiting." and the sentence (with a bid named, the sentence stays in Help only). No act. More holds only Compare edits, since it can fill the page; it stays in More, not a button, because it is an occasional check and not the page's act, and the title row then reads the same in every state (D-618). |
| Answers waiting | The regions above. The check-in's From RFPs pass draws this from `scripts/seed-sent-bid-shots.ts`, one invented sent bid with two approved answers, on its own fixture, never with the 50-page baseline (it adds a bid to Today, RFPs and Insights). |
| Viewer | Sees what waits; deciding is a writer's ("Only writers … " line once). |
| Blocked by a claim | The blocker sits under the question, above the answer; Add explains why it cannot. |
