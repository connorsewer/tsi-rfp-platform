import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * G-34 (docs/ui/accessibility.md): role="alert" interrupts a screen reader, so it is kept for an error,
 * a failure or a refusal the person must act on now. A confirmation, a progress note, a count, an empty
 * state or a warning given in advance is role="status" (polite). Every alert region below was read and
 * judged an error; a new one is a choice to make on purpose, then add it here.
 */
const REVIEWED: Record<string, number> = {
  "app/error.tsx": 2,
  "app/global-error.tsx": 1,
  "app/settings/agents/key-forms.tsx": 2,
  "app/settings/agents/routine-forms.tsx": 1,
  "app/settings/crm/crm-import-form.tsx": 1,
  "app/settings/crm/crm-sync-form.tsx": 1,
  "app/settings/crm/crm-write-form.tsx": 1,
  "app/settings/settings-forms.tsx": 1,
  "app/settings/system/backup-form.tsx": 1,
  "app/settings/system/portals/portal-watch-form.tsx": 1,
  "components/ask/ask-panel.tsx": 1,
  "components/auth/sign-in-forms.tsx": 1,
  "components/decide/action-button.tsx": 1,
  "components/decide/form-move.tsx": 1,
  "components/decide/kickoff-questions-editor.tsx": 1,
  "components/export/upload-copy.tsx": 1,
  "components/go-no-go/summary-actions.tsx": 1,
  "components/extract/confirm-form.tsx": 1,
  "components/extract/gate-form.tsx": 1,
  "components/extract/job-status.tsx": 1,
  "components/extract/read-the-rfp-again.tsx": 1,
  "components/extract/requirement-edit.tsx": 4,
  "components/extract/run-extraction.tsx": 1,
  "components/extract/suggested-passes.tsx": 1,
  "components/intake/mailbox-actions.tsx": 1,
  "components/intake/new-intake-dialog.tsx": 1,
  "components/intake/review-form.tsx": 1,
  "components/library/add-document.tsx": 1,
  "components/library/ask.tsx": 1,
  "components/library/bulk-sheet.tsx": 1,
  "components/library/detail/content-editor.tsx": 1,
  "components/library/detail/owner-picker.tsx": 2,
  "components/library/detail/recheck-editor.tsx": 1,
  "components/library/detail/restricted-editor.tsx": 2,
  "components/library/detail/trust-decision-sheet.tsx": 1,
  "components/library/find-replace.tsx": 1,
  "components/library/new-entry.tsx": 1,
  "components/library/review-card.tsx": 1,
  "components/package/add-files-dialog.tsx": 1,
  "components/package/attest-form.tsx": 1,
  "components/package/file-correction.tsx": 1,
  "components/qa/buyer-qa-view.tsx": 9,
  "components/review-link/expert-answer-form.tsx": 1,
  "components/review-link/review-form.tsx": 1,
  "components/review-link/route-answer-form.tsx": 1,
  "components/rfp/crm-add-line.tsx": 1,
  "components/rfp/crm-match-line.tsx": 1,
  "components/rfp/details-dialog.tsx": 1,
  "components/rfp/portfolio/add-rfp-dialog.tsx": 1,
  "components/rfp/rfp-more-menu.tsx": 1,
  "components/shell/admin-prompt.tsx": 1,
  "components/shell/delete-record.tsx": 1,
  "components/today/answers-inline-form.tsx": 1,
  "components/today/confirm-fields-form.tsx": 1,
  "components/today/directory-gaps-form.tsx": 1,
  "components/today/intake-inline-form.tsx": 1,
  "components/today/library-review-form.tsx": 1,
  "components/today/owner-inline-form.tsx": 1,
  "components/today/past-deadline-form.tsx": 1,
  "components/tsi/human-act.tsx": 1,
  "components/tsi/submit-button.tsx": 1,
  "components/ui/field.tsx": 1,
  "components/work/owner-form.tsx": 1,
  "components/write/answer-acts.tsx": 7,
  "components/write/ask-buyer.tsx": 1,
  "components/write/document-edit.tsx": 1,
  "components/write/library-used.tsx": 2,
  "components/write/proposal-form.tsx": 1,
  "components/write/review-link-form.tsx": 2,
  "components/write/word-desk.tsx": 1,
};

/** Alerts that are not drawn in the error colour: the two page-level failures and Ask's composer line (another thread's file). */
const UNCOLOURED = new Set(["app/error.tsx", "app/global-error.tsx", "components/ask/ask-panel.tsx"]);

const ALERT = /role=(?:"alert"|\{[^}]*"alert")/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("alert and status regions", () => {
  it("keeps role=\"alert\" to the reviewed error regions", () => {
    const found: Record<string, number> = {};
    for (const { file, text } of files) {
      const n = [...text.matchAll(ALERT)].length;
      if (n) found[file] = n;
    }
    expect(found).toEqual(REVIEWED);
  });

  it("never uses aria-live=\"assertive\"; a polite region is role=\"status\"", () => {
    const offenders = files.filter(({ text }) => /aria-live=["{]?["']?assertive/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("draws a literal alert in the error colour, so what is announced as an error looks like one", () => {
    const offenders = files
      .filter(({ file }) => !UNCOLOURED.has(file))
      .flatMap(({ file, text }) =>
        [...text.matchAll(/role="alert"/g)]
          .filter((m) => {
            const start = text.lastIndexOf("<", m.index);
            const tag = text.slice(start, text.indexOf(">", m.index));
            return !/(?<![\w-])text-(gov-contradicts|destructive)(?![\w-])/.test(tag);
          })
          .map((m) => `${file}:${text.slice(0, m.index).split("\n").length}`),
      );
    expect(offenders).toEqual([]);
  });
});
