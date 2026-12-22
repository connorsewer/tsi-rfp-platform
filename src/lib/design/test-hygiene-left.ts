/**
 * AGENTS.md "Tests guard behavior". What the test-hygiene guard (test-hygiene.test.ts) allows today. The lists only
 * go down: the guard fails when a test reads a source file or has a fixed wait the list does not name, and when the
 * list names one the test no longer has, so take it off in the same pull request. A prune pass works through
 * SOURCE_READERS_LEFT one area at a time.
 */

/** Test files that read named source files and match their text, with the files each reads. */
export const SOURCE_READERS_LEFT: Record<string, readonly string[]> = {
  "src/components/ask/citation-card.test.ts": [
    "src/components/ask/answer.tsx",
    "src/components/ask/inline-citation.tsx",
    "src/components/ask/sources.tsx",
    "src/components/evidence/cite-pill.tsx",
  ],
  "src/components/ask/conversations.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/conversations.tsx",
  ],
  "src/components/ask/finish.test.ts": [
    "src/components/ask/ask-button.tsx",
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/blocks/table-block.tsx",
    "src/components/shell/app-shell.tsx",
  ],
  "src/components/ask/markers.test.ts": [
    "src/app/globals.css",
    "src/components/ask/answer.tsx",
  ],
  "src/components/ask/mentions.test.ts": [
    "src/app/api/ask/people/route.ts",
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/composer-menu.tsx",
  ],
  "src/components/ask/message-scroller.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/message-scroller.tsx",
  ],
  "src/components/ask/panel-parts.test.ts": ["src/components/ask/act-card.tsx"],
  "src/components/ask/pin-chip.test.ts": [
    "src/components/ask/composer.tsx",
    "src/components/ask/pin-chip.tsx",
  ],
  "src/components/ask/shared-view.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/conversations.tsx",
    "src/components/ask/turn-view.tsx",
    "src/components/ask/use-ask.ts",
  ],
  "src/components/ask/tray.test.ts": [
    "src/components/ask/add-to-ask.tsx",
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/composer.tsx",
  ],
  "src/components/ask/wide-block.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/wide-block.tsx",
    "src/components/shell/app-shell.tsx",
  ],
  "src/components/ask/workflows.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/composer.tsx",
    "src/components/ask/turn-view.tsx",
  ],
  "src/components/evidence/evidence-cache.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/land.ts",
    "src/components/shell/undo.tsx",
  ],
  "src/components/extract/fields-view.test.ts": [
    "src/components/extract/fields-view.tsx",
  ],
  "src/components/library/detail/content-editor.test.ts": [
    "src/components/library/detail/content-editor.tsx",
  ],
  "src/components/rfp/record-frame.test.ts": [
    "src/app/rfps/[rfp_id]/submission/debrief/page.tsx",
  ],
  "src/components/shell/away.test.tsx": [
    "src/components/shell/app-shell.tsx",
    "src/components/shell/away.tsx",
    "src/components/shell/shell-state.tsx",
  ],
  "src/components/shell/keep-dock.test.ts": [
    "src/components/shell/app-shell.tsx",
  ],
  "src/components/today/ask-foot.test.ts": [
    "src/app/today/page.tsx",
    "src/components/ask/ask-panel.tsx",
    "src/components/today/ask-foot.tsx",
    "src/components/today/today-keys.tsx",
  ],
  "src/lib/actions/registry.test.ts": ["src/lib/actions/registry.ts"],
  "src/lib/ask/next-move.test.ts": ["src/components/ask/ask-panel.tsx"],
  "src/lib/library/review-progress.test.ts": [
    "src/components/library/health-strip.tsx",
  ],
  "src/lib/shell/away.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/conversations.tsx",
  ],
  "src/lib/shell/workspace.test.ts": [
    "src/components/ask/conversations.tsx",
    "src/components/shell/app-shell.tsx",
  ],
};

/**
 * Test files that read named source files to hold a written rule, with the rule and the files. The rule (a `D-NNN`
 * or the doc it keeps in step) must appear in the file. A new guard of this kind is added here in review, never to
 * make a single-file text match pass.
 */
export const RULE_GUARDS: Record<
  string,
  { rule: string; reads: readonly string[] }
> = {
  "src/components/shell/theme.test.ts": {
    rule: "D-230",
    reads: ["src/app/globals.css"],
  },
  "src/lib/actions/act-page.test.ts": {
    rule: "D-189",
    reads: ["src/lib/actions/act-page.ts"],
  },
  "src/lib/design/foundations.test.ts": {
    rule: "docs/ui/foundations.md",
    reads: ["src/app/globals.css"],
  },
  "src/lib/export/styles/style-template.test.ts": {
    rule: "D-653",
    reads: ["src/lib/export/styles/catalog.generated.ts"],
  },
  "src/lib/design/v2-coverage.test.ts": {
    rule: "D-206",
    reads: ["src/app/globals.css"],
  },
  "src/lib/library/link-rules-guard.test.ts": {
    rule: "D-085",
    reads: ["src/lib/library/fact-link-rules.ts", "src/lib/governance/certifications.ts", "src/lib/governance/standards.ts", "src/lib/governance/certification-set.ts", "src/lib/governance/certifications-fact.ts", "src/lib/facts/resolve.ts"],
  },
  "src/lib/text/ligature-fix.test.ts": {
    rule: "D-281",
    reads: ["src/lib/ingest/passages/pdf-runs-worker.mjs"],
  },
};

/**
 * Browser tests and walk flows with fixed waits (`waitForTimeout`), with how many each has. The one left proves a
 * second send did not happen, which nothing on the page shows, so it waits a bounded time on purpose.
 */
export const FIXED_WAITS_LEFT: Record<string, number> = {
  "tests/e2e/app.spec.ts": 1,
};
