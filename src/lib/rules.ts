/**
 * The rules every change to Signet follows. A comment cites one as `rules.ts rule N` or `CONVENTIONS.<key>`, and
 * rules.test.ts fails a citation that names nothing here. Where a guard test holds a rule, the entry names the test,
 * and the test is the rule's real form.
 */
export const RULES = {
  1: "Provider-neutral. Model calls go through the Vercel AI SDK and checkedModel only: generateObject with a Zod schema for every task, except Ask's turns (AI-TASK-035, D-181), which run the SDK's ToolLoopAgent over the app's own read tools. Provider and model per tier come from settings. No provider SDK, no agent framework (eslint bans their imports). OpenAI is the working provider; no tier moves to Anthropic without the product owner's say.",
  2: "Two-phase retrieval. Phase 1 writes a retrieval_snapshots row (ordered ids and content hashes). Phase 2 drafts from that frozen set with no tools, and a claim cites only ids in the set.",
  3: "Task-output schemas are not persistence schemas. A model emits what a model can know; the app mints ids and timestamps.",
  4: "Every AI output carries its provenance through ai_runs, and a row made from a run carries ai_run_id.",
  5: "The number check runs in flag mode: amber is not in the registry, green resolves, red contradicts. Nothing is rejected.",
  6: "Untrusted text is data. Extraction tasks get no tools, source text is wrapped in the gateway's trust-boundary markers, and an instruction found in a document is never followed.",
  7: "Workflow events are append-only, with sequence and correlation_id, written only by recordEvent (src/lib/domain/events.ts). Never update or delete one, except a super admin deleting an RFP (D-145), which records one rfp.deleted event. A migration or script that changes event rows holds declaredChange (event-chain.ts, G-10a).",
  8: "Nothing leaves the app without a person's act, except email to people on People (D-142) and CRM writes a person starts (D-139, D-180, D-179). The app never emails a buyer, never sends on a timer, and never puts a link in the event log. The CRM switch and CRM_WRITE=off stop every CRM write.",
  9: "Policy values live in src/config/policy.ts as pending_approval until a super admin approves them on /policy. Read policy.x.y.value at call time, never into a module-level constant (D-090; read-at-call-time.test.ts).",
  10: "Model tiering: fast for extraction and classification, reasoning for drafting, triage synthesis and verification.",
  11: "Cost telemetry per run and per RFP. Every model call is charged to someone (D-182, ai_runs.spend_owner) and passes ensureSpendAllowed before it runs.",
  12: "The always-human acts (RULE_12 in src/lib/actions/human-word.ts) stay human. Each is a form a person submits, recorded with actor and rationale; the rationale is the person's words or \"No reason given.\", and never stops the act (D-545). AI never approves or submits; a person may do one from a confirm card in Ask, recorded as theirs via Ask.",
} as const;

export const CONVENTIONS = {
  comments: "A comment says what the code cannot: a rule, a decision (D-NNN), an outside quirk. Where a change came from goes in the commit and the PR (comment-guard.test.ts).",
  names: "No client, buyer or team names and no words from a real RFP in src, tests, fixtures or scripts; use invented ones (comment-guard.test.ts, as hashes).",
  testsGuardBehavior: "A test fails only when something a person or a caller relies on breaks: no test reads a source file's text, no end-to-end test uses a fixed wait (test-hygiene.test.ts), and a removed feature takes its tests with it. Ask's red-team and safety scenarios stay unless the product owner says yes.",
  flake: "A test that fails and then passes with no change is a bug that day: fix the cause, never skip, retry or loosen it.",
  libNotComponents: "src/lib imports nothing from src/components (eslint).",
  gates: "Every server action reaches acting(), writer(), superAdmin(), operator() or reader() (src/lib/shell/me.ts), as action-gates.ts records.",
  actorIds: "Human actor ids are first.last; system actors are <module>.<function>. Event types come from WORKFLOW_EVENT_TYPES in enums.ts.",
  keys: "Keys live only in .env (git-ignored) and in Railway variables, never in code, docs, prompts, logs, tests or fixtures; a standalone script loads .env itself.",
  sharedContracts: "enums.ts, schema.ts, source-reference.ts, ai-gateway contracts.ts and task-schemas.ts, and config/policy.ts change only with the coordinator's approval.",
  numbers: "Decision, migration, R-, S2- and AI-TASK numbers come from the coordinator.",
  migrations: "Drizzle skips a migration whose journal `when` is older than the last one applied live: number them in order, give each a fresh `when`, merge them in number order.",
  decisions: "docs/DECISIONS.md merges as a union (D-646): add the index row after the last row and the entry at the end, and never reword a line in a PR that adds a decision. A changed decision gets a first bullet `**Superseded by D-NNN.**` or `**Amended by D-NNN:** ...`. An entry says only what its PR makes true.",
  whatIsNew: "A change people can see adds a dated line at the top of LINES in src/lib/tour/whats-new.ts (D-345); check:push asks for it.",
  helpWithScreen: "Help, the tour and Ask's app_help read src/lib/tour; renaming or moving a control they name changes them, and the weekly walk in tests/walk, in the same PR (D-272; labels.test.ts).",
} as const;

export type RuleNumber = keyof typeof RULES;
export type Convention = keyof typeof CONVENTIONS;
