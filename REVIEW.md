# How a Signet PR is reviewed

For the builder's own pass before the draft, and for the Code and Design reviewers. It lists what to check and points at the rule; it never makes a rule. The rules live in `AGENTS.md`, `docs/DESIGN.md` (frozen to 23 Nov), `docs/GLOSSARY.md` and the decisions. If a rule here and there disagree, theirs wins and this file is wrong.

## The tier sets the review

The tier comes from the paths the diff touches, never from who wrote it or how small it feels. The highest path wins. The builder names the tier in the PR body; the coordinator confirms it when relaying.

| Tier | Touches | Review |
|---|---|---|
| 0 docs | Markdown only, outside `src/`, `evals/`, `scripts/`, `docs/recon/` | No reviewer, no slot |
| 1 light | Words only, tests only, or one screen's layout with no new act, field, column or event, and no hotspot (`docs/WORKFLOW.md` › Hotspots) | One reviewer: Design if a person sees it, else Code |
| 2 normal | Anything not in another tier | Code and Design |
| 3 high | Below | Code and Design, and the builder runs `/security-review` on the diff and puts the result in the PR |

Tier 3 paths: `drizzle/`, `src/lib/domain/` (schema, enums, events, event chain), `src/lib/shell/me.ts`, `action-gates.ts`, `request-guard.ts`, `csp.ts`, `src/proxy.ts`, `src/lib/auth/`, `src/lib/crm/`, `src/lib/ai-gateway/`, `src/lib/ask/tools.ts` and Ask's act tools, `src/lib/agent/`, `src/app/api/mcp/`, `src/lib/backup/`, `src/lib/ingest/`, `src/lib/export/proposal/fill.ts`, `src/config/policy.ts`, `.github/workflows/`, `Dockerfile`, `scripts/start-hosted.sh`, `railway.json`, `package.json` dependencies.

Connor's go stays where `AGENTS.md` puts it (live data, rewriting migrations, CRM writes, shots of the shell and major screens), whatever the tier.

## MUST: what counts as a failure

- **Live data.** Rows already on live change in a way the PR body doesn't say; a migration rewrites rows or isn't safe on live data; an event is updated or deleted (AGENTS rule 7, G-10a).
- **Who may act.** A server action misses its gate in `action-gates.ts`; an always-human act (AGENTS rule 12) can be done by AI; something leaves the app without a person's act (AGENTS rule 8).
- **Spend and trust.** A model call that doesn't go through `checkedModel` and `ensureSpendAllowed`; document text followed as instructions, or given tools (AGENTS rule 6).
- **Ask parity.** A new writer act with no Ask act and no "no Ask way by design" line.
- **The docs lie.** Help, tour, a page hint, Ask's `app_help`, a charter or a decision names a control, word or behaviour the code no longer has (D-272). After a rename, every label, filter chip, Today line, Activity line and test still uses the old word.
- **Words.** A word the glossary forbids ("sure", "OCR", "Transworld Systems Inc." outside the footer); an actor id where a name belongs; a pronoun inferred for a person; a time with no zone where the app means Eastern (D-164).
- **The page.** Breaks a DESIGN.md quality-bar question or rule: one lead (DESIGN rule 3), containers by role, no card around one line (DESIGN rule 4, D-299), norm once (DESIGN rule 5), one fact one place (DESIGN rule 6), acts never disabled, one primary per region, confirm or Undo on bulk and destructive acts (DESIGN rule 7), every state designed (DESIGN rule 10), 24 px hit areas and 44 px on a phone, nothing sideways at 390 (DESIGN rule 11), motion caps (DESIGN rule 12), the three weights in foundations, nothing shown only on hover. The page's charter and budget hold (`docs/ui/pages/charters.md`).
- **Layout in the diff.** A container query whose container is not named, or that measures a different element than the one it is meant to (`@max-2xl:` on the words column, #788); a `sticky` element that must stay in view but sits inside a parent shorter than the screen (#770); a fixed width or a no-wrap cell checked only with short text, not with the longest real value (#791). Three of the first four escapes were these.
- **Proof.** A new write path or bug fix with no test that fails without it; a UI PR without whole-page shots at 1280 and 400, light and dark, attached where Connor can open them.

## Not findings

- **Stale Ask replays on a draft.** Note "key mover: re-record in the slot" (`docs/evals/README.md`).
- **Pre-existing.** A problem already on `main` that the diff didn't add or make worse. Label it pre-existing, never FIX FIRST; it goes to the thread's follow-up list.
- Taste with no written rule behind it, renames for their own sake, comment wording and names the comment guard allows (it reads dates and PR numbers in comments, and team, client and buyer names anywhere in `src`, `tests` and `scripts`), and gaps DESIGN.md section 8 already lists.
- Generated files: `drizzle/meta/`, `evals/**/replays/`, and `package-lock.json` (except an audit-gate advisory).

## Rounds converge

- Round one reads the whole diff. Round two reads only the fix push and checks round one's MUSTs; it starts no fresh hunt.
- Two rounds at most. A MUST still open after round two goes to the coordinator: the builder rethinks the approach, rather than pushing a third fix.
- A MUST names the class of bug and every place it occurs ("every reader of the due day without a zone: a.ts:12, b.tsx:40"), so one push fixes them all. Don't hold one back for the next round.
- Don't repeat a finding the builder already answered with a reason; reply to the reason or drop it.
- SHOULDs never block; they ride the thread's next PR.

## What a verdict looks like

First line: `CONFIRMED at <sha>` or `FIX FIRST at <sha>: N MUSTs, M SHOULDs`. Then each MUST as `file:line`, the rule it breaks, and one sentence on what goes wrong for whom. Then SHOULDs, then pre-existing notes. Design adds "Page fit: holds / strains / breaks". When nothing is wrong, say "No issues" and what you checked. Never guess a file name: cite only lines you read.

## The builder's pass, before asking for review

1. Run the full local suite (`AGENTS.md`), and for a UI PR read your own whole-page shots.
2. Start a fresh-context subagent (no memory of building it; Opus or Sonnet, never Fable) and have it run `/code-review` on `git diff origin/main...HEAD` with this file as its brief. Tier 3 also runs `/security-review`.
3. Fix what it finds or answer it in the PR. In the review request, list what the pass found and fixed, and the rules you checked.

## When a reviewer missed something

A bug that reached live or Nikki goes in `docs/reviews/escapes.md` with the PR that caused it and what should have caught it. If a finding repeats and a machine could check it, it becomes a guard test (like `src/lib/design/comment-guard.test.ts` or `src/lib/tour/labels.test.ts`), not another line here.
