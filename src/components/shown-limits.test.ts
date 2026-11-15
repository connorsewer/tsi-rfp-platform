import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KEEP_DAYS } from "@/lib/ask/keep";
import { INVITE_DAYS } from "@/lib/auth/invite";
import { PICTURE_MAX_BYTES, PICTURE_MAX_MB } from "@/lib/feedback/limits";
import { refusal } from "@/lib/actions/refusals";
import { REVIEW_DUE_DAYS } from "@/lib/library/facets";
import { EXPIRING_DAYS } from "@/lib/library/artifact-match";
import { UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import { ADMIN_HOURS } from "@/lib/shell/admin-hours";
import { DUE_WINDOW_DAYS } from "@/lib/insights/filter-words";
import { PINNED_EMPTY } from "@/components/ask/conversations";
import { PICTURE_REFUSED } from "@/components/feedback/send-feedback";
import { QUEUE_WORDS } from "@/components/library/library-view";

const LIMITS: Record<string, number> = { KEEP_DAYS, INVITE_DAYS, ADMIN_HOURS, DUE_WINDOW_DAYS, REVIEW_DUE_DAYS, EXPIRING_DAYS, UPLOAD_LIMIT_MB, PICTURE_MAX_MB };

/**
 * Words written in JSX or a template in a file, with each limit put in by name as a page would:
 * `{INVITE_DAYS}` or `${INVITE_DAYS}` becomes 7. The sentence stays in the JSX so the
 * one-sentence guard (lib/design/one-sentence.ts) still reads it.
 */
function shown(file: string, written: string): string {
  const code = readFileSync(join(process.cwd(), "src", file), "utf8");
  expect(code, `${file} no longer says: ${written}`).toContain(written);
  return written.replace(/\$?\{([A-Z_]+)\}/g, (_, name: string) => String(LIMITS[name]));
}

const SENTENCES: Record<string, string> = {
  PINNED_EMPTY,
  PICTURE_REFUSED,
  expiring: QUEUE_WORDS.expiring,
  feedback_picture: refusal("feedback_picture").message,
  invite: shown("components/people/sign-in-cell.tsx", "You get a link to send them; it works once, for {INVITE_DAYS} days."),
  invite_add: shown("components/people/sign-in-cell.tsx", "`Add the email they will sign in with. You get a link to send them; it works once, for ${INVITE_DAYS} days.`"),
  link_once: shown("components/people/sign-in-cell.tsx", "It is shown only now. It lets them set a password once, within {INVITE_DAYS} days. Send it by Teams or email yourself."),
  team_invite: shown("components/people/team-sign-in.tsx", "You get a link to send them; it works once, for {INVITE_DAYS} days. Nothing is emailed."),
  expired: shown("app/welcome/[token]/page.tsx", "It was already used, or it is more than ${INVITE_DAYS} days old. Ask a super admin to send a new one."),
  unlock: shown("components/shell/admin-prompt.tsx", "Only a super admin can change this. The password unlocks admin edits in this browser for {ADMIN_HOURS} hours."),
  admin_on: shown("app/settings/page.tsx", "`On. Those edits ask for the admin password, once per browser for ${ADMIN_HOURS} hours.`"),
  exhibit: shown("components/exhibits/exhibits-view.tsx", "PDF, Word, Excel, PowerPoint or an image, up to {UPLOAD_LIMIT_MB} MB."),
  saved_view: shown("components/library/saved-views.tsx", "`Review due in ${REVIEW_DUE_DAYS} days`"),
  due_tile: shown("components/insights/leadership-view.tsx", "`Due in ${DUE_WINDOW_DAYS} days`"),
  due_card: shown("lib/insights/export.ts", "`Open RFPs due in the next ${DUE_WINDOW_DAYS} days, and any already late."),
  at_risk_row: shown("lib/insights/export.ts", "`At risk in ${DUE_WINDOW_DAYS} days`"),
  tour_insights: shown("lib/tour/steps.ts", "`Live RFPs, what is due in the next ${DUE_WINDOW_DAYS} days, the win rate"),
  renew: shown("lib/today/acts.ts", '"expire"} within ${EXPIRING_DAYS} days`'),
};

describe("screen words that name a limit", () => {
  it("read exactly as they did before the limits were named", () => {
    expect(SENTENCES).toEqual({
      PINNED_EMPTY: "None pinned. Pin one from its menu to keep it past 90 days.",
      PICTURE_REFUSED: "A screenshot is a PNG or JPEG of 10 MB or less.",
      expiring: "review due in 30 days",
      feedback_picture: "That feedback was not sent: the screenshot is not a PNG or JPEG of 10 MB or less. Take the screenshot again, or send the note without it.",
      invite: "You get a link to send them; it works once, for 7 days.",
      invite_add: "`Add the email they will sign in with. You get a link to send them; it works once, for 7 days.`",
      link_once: "It is shown only now. It lets them set a password once, within 7 days. Send it by Teams or email yourself.",
      team_invite: "You get a link to send them; it works once, for 7 days. Nothing is emailed.",
      expired: "It was already used, or it is more than 7 days old. Ask a super admin to send a new one.",
      unlock: "Only a super admin can change this. The password unlocks admin edits in this browser for 12 hours.",
      admin_on: "`On. Those edits ask for the admin password, once per browser for 12 hours.`",
      exhibit: "PDF, Word, Excel, PowerPoint or an image, up to 50 MB.",
      saved_view: "`Review due in 30 days`",
      due_tile: "`Due in 30 days`",
      due_card: "`Open RFPs due in the next 30 days, and any already late.",
      at_risk_row: "`At risk in 30 days`",
      tour_insights: "`Live RFPs, what is due in the next 30 days, the win rate",
      renew: '"expire"} within 30 days`',
    });
    expect(PICTURE_MAX_BYTES).toBe(10 * 1024 * 1024);
  });

  it("never say a count of one with a plural unit, so a limit set to 1 needs its words rewritten", () => {
    // The sentences put the digits and the unit side by side and have no singular form.
    for (const [name, n] of Object.entries(LIMITS)) expect(n, name).toBeGreaterThan(1);
    for (const words of Object.values(SENTENCES)) expect(words).not.toMatch(/\b1 (days|hours)\b/);
  });
});
