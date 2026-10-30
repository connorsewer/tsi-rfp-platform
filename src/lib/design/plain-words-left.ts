/**
 * D-305: the audit's words still in the source, by file and rule (plain-words.ts), and how many times. PR 7 took out
 * the rest; these stay on purpose: the CRM's own field name, the expert sheet's column and file names, a developer's
 * self-check script and notes no page shows. The test fails when a count goes up, and when one goes down, so a fix
 * also lowers or removes its line here. Never add a line: write the plain word instead.
 */
export const PLAIN_WORDS_LEFT: Record<string, number> = {
  "config/policy.ts:on its own": 1,
  "lib/actions/parity.ts:on its own": 2,
  "lib/actions/parity.ts:settle": 1,
  "lib/crm/write-back.ts:disposition": 1,
  "lib/retrieve/import/index.ts:SME": 1,
  "lib/retrieve/import/sme-list.ts:SME": 1,
  "lib/review/selfcheck.ts:on file": 1,
  "lib/review/selfcheck.ts:SME": 2,
  "lib/shell/action-gates.ts:on its own": 1,
};
