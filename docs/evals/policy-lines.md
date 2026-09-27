# Policy lines against measured reads

Generated 2026-09-27 06:27 UTC by `scripts/eval-policy-lines.ts`. Every value is still pending approval in `src/config/policy.ts`; nothing here changes one.

A *wrong act* is a read the app acted on when a person says it shouldn't have. A *missed act* is one that should have moved something and stayed under the line. The suggested line keeps wrong acts at or under 2% and misses the fewest.

Read from: no labeled reads yet.

Not measured yet (no labeled reads):

- `intake.triage_accept` at 0.8: stores Jev's label for a notice.
- `decision.gate_judge_accept` at 0.8: takes Jev's read of a mandatory gate.
- `decision.loss_theme_accept` at 0.7: counts a loss under a theme.
- `drafting.citation_check_accept (green)` at 0.8: shows a sentence green.
- `drafting.citation_check_accept (red)` at 0.8: flags a sentence red.
- `drafting.requirement_coverage_min` at 0.8: sends a draft back as incomplete.
- `drafting.stale_read_accept` at 0.9: marks a cited source out of date.
- `drafting.binding_accept` at 0.8: marks a draft as committing TSI.
- `sme.reply_answers_min` at 0.5: suggests a follow-up to an expert reply.
- `sme.reply_contradicts_accept` at 0.8: asks for the answer to be revised.
- `sme.subject_judge_accept` at 0.6: routes a question by its judged subject.
- `sme.review_subject_accept` at 0.55: names the subject area whose owner checks a drafted answer.
- `decision.field_copy_accept` at 0.8: copies an extracted field onto the RFP.
- `decision.reference_file_accept` at 0.8: leaves a file out of extraction as reference.
- `decision.contract_position_accept` at 0.7: labels TSI's position on a contract term.
- `drafting.placement_accept` at 0.5: keeps a suggested place where an instruction is met.
- `decision.outcome_read_accept` at 0.8: fills the outcome form with Jev's read of pasted notes.
- `drafting.addendum_answer_accept` at 0.5: links an addendum's answer to the question TSI logged.
- `drafting.reworded_accept` at 0.8: links two questions to share one answer.
- `drafting.addendum_change_accept` at 0.7: flags an answer an addendum changes.
- `drafting.promise_red_below` at 0.2: flags a commitment red.
- `governance.number_pick_confidence_min` at 0.6: holds a wrong-looking number at amber, unsure which fact it states.
- `library.fold_accept` at 0.85: folds one library answer into another.
- `library.conflict_accept` at 0.7: marks two library answers as in conflict.
- `library.family_accept` at 0.8: groups two entries as one answer family.
- `library.topic_accept` at 0.8: adds a subject tag to a library entry.
- `library.client_specific_accept` at 0.7: demotes an answer as written for one client.
- `library.subject_accept` at 0.6: suggests an entry's owner by its subject.
- `library.facts_red_min` at 0.85: flags a library figure as wrong.
