/**
 * AGENTS.md "Tests guard behavior". What the test-hygiene guard (test-hygiene.test.ts) allows today. The lists only
 * go down: the guard fails when a test reads a source file or has a fixed wait the list does not name, and when the
 * list names one the test no longer has, so take it off in the same pull request. A prune pass works through
 * SOURCE_READERS_LEFT one area at a time. The plan is test-hygiene/plan.md in the project files.
 */

/** Test files that read named source files and match their text, with the files each reads. */
export const SOURCE_READERS_LEFT: Record<string, readonly string[]> = {
  "src/components/ask/citation-card.test.ts": [
    "src/components/ask/answer.tsx",
    "src/components/ask/inline-citation.tsx",
    "src/components/ask/sources.tsx",
    "src/components/evidence/cite-pill.tsx",
  ],
  "src/components/ask/composer.test.ts": [
    "src/components/ask/composer.tsx",
    "src/components/ask/context-ring.tsx",
  ],
  "src/components/ask/conversations.test.ts": [
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/conversations.tsx",
  ],
  "src/components/ask/copy.test.ts": [
    "src/components/ask/actions.tsx",
    "src/components/ask/blocks/table-block.tsx",
    "src/components/ask/turn-view.tsx",
  ],
  "src/components/ask/escape.test.ts": ["src/components/ask/ask-panel.tsx"],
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
  "src/components/ask/sources.test.ts": [
    "src/components/ask/answer.tsx",
    "src/components/ask/sources.tsx",
    "src/components/ask/turn-view.tsx",
  ],
  "src/components/ask/steps.test.ts": ["src/components/ask/work-line.tsx"],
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
  "src/components/shell/away.test.ts": [
    "src/components/ask/agent-mark.tsx",
    "src/components/ask/ask-button.tsx",
    "src/components/ask/ask-panel.tsx",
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
  "src/lib/ask/find.test.ts": ["src/lib/ask/manual.ts", "src/lib/ask/tools.ts"],
  "src/lib/ask/items.test.ts": ["src/lib/ask/turn.ts"],
  "src/lib/ask/next-move.test.ts": [
    "src/app/api/ask/next/route.ts",
    "src/components/ask/ask-panel.tsx",
    "src/components/ask/composer.tsx",
    "src/components/ask/ghost.ts",
  ],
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
  "src/lib/design/v2-coverage.test.ts": {
    rule: "D-206",
    reads: ["src/app/globals.css"],
  },
  "src/lib/text/ligature-fix.test.ts": {
    rule: "D-281",
    reads: ["src/lib/ingest/passages/pdf-runs-worker.mjs"],
  },
};

/** Browser tests and walk flows with fixed waits (`waitForTimeout`), with how many each has. */
export const FIXED_WAITS_LEFT: Record<string, number> = {
  "tests/e2e/answer-pictures.spec.ts": 1,
  "tests/e2e/app.spec.ts": 1,
  "tests/e2e/info-tip.spec.ts": 1,
  "tests/e2e/requirements-pages.spec.ts": 1,
  "tests/walk/review-and-draft.walk.ts": 1,
};
