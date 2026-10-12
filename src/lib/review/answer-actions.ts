import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { checkInBackground, isChecking } from "@/lib/draft/check-answer";
import { answerVersion, named, NO_QUESTION, versionOf } from "@/lib/draft/drafting-previews";
import { checkedVersions } from "@/lib/governance/run";
import { approveResponse, editResponse, restoreVersion, sendBack, writeResponse } from "./states";

/**
 * An answer's own acts on Answers and Today, defined once (WO-ask step 2, conversion slice A). The
 * pages' buttons serve these through `serverAction` in `app/rfps/[rfp_id]/review/actions.ts`, which
 * turns the version a button shows into its question and version. Ask brings an earlier version's
 * words back itself, and Undo this turn withdraws them (`withdrawRestored`); it puts sending an
 * answer back on a card, because the reason wakes agents and the next revision reads it. Approving
 * is a person's word (confirm), and an answer's words are a person's own (line): Ask proposes new
 * words with `answer_revise` instead.
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
// A button whose answer is gone since hands over no question; it is refused in a sentence, not a schema's words.
const requirement_id = z.string().min(1, NO_QUESTION).describe("The question's id, from the RFP's Answers or Draft page.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
/** The RFP's pages and Today, which lists the answers waiting on someone. */
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a check starts. */
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

/** The version a button showed, or the newest when it names none; a version that isn't the newest any more refuses as stale. */
function newestOf(db: Db, i: { rfp_id: string; requirement_id: string; version?: number | null }) {
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return refuse("invalid_input", found);
  const newest = currentResponse(db, found.q.requirement_id)!;
  if (newest.response_item_id !== found.a.response_item_id) return refuse("invalid_input", `Version ${newest.version} of ${named(found.q)} was saved since. Read it first.`);
  return found;
}

function restorePreview(db: Db, i: { rfp_id: string; requirement_id: string; version: number }): ActionPreview | ActionRefusal {
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return refuse("invalid_input", found);
  const { q, a } = found;
  const newest = currentResponse(db, q.requirement_id)!;
  if (newest.response_item_id === a.response_item_id) return refuse("invalid_input", `Version ${a.version} is already the newest of ${named(q)}.`);
  if (newest.response_text === a.response_text) return refuse("invalid_input", `Version ${newest.version} of ${named(q)} already has version ${a.version}'s words.`);
  return {
    says: `Bring back version ${a.version}'s words for ${named(q)}, as version ${newest.version + 1}`,
    shows: { question: named(q), from_version: a.version, version: newest.version + 1 },
    versions: answerVersion(q, newest),
  };
}

function sendBackPreview(db: Db, i: { rfp_id: string; requirement_id: string; version?: number | null; reason: string }): ActionPreview | ActionRefusal {
  const found = newestOf(db, i);
  if ("ok" in found) return found;
  const { q, a } = found;
  return {
    says: `Send ${named(q)} back to drafting: “${i.reason}”`,
    shows: { question: named(q), version: a.version, reason: i.reason },
    versions: answerVersion(q, a),
  };
}

export const REVIEW_ANSWER_ACTIONS = {
  /** Backlog M7: an older version's words, saved as the next version and checked like any edit, charged to the person. */
  answer_restore: defineAction({
    name: "answer_restore",
    title: "Bring back an earlier version's words",
    describe: "Brings back one earlier version's words as the answer's next version, which the checks then read; every version stays in its history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().describe("The earlier version whose words come back, from the answer's versions on the Answers page."),
    }),
    preview: (i, { db }) => restorePreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const shown = restorePreview(db, i);
      if ("ok" in shown) return shown;
      const older = versionOf(db, i.rfp_id, i.requirement_id, i.version) as Exclude<ReturnType<typeof versionOf>, string>;
      const r = restoreVersion(db, { response_item_id: older.a.response_item_id, actor_id: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: `Version ${i.version} restored as version ${r.response_item.version}. Checking it now.` };
    },
  }),

  /**
   * Back to drafting with a reason. A card: the reason wakes agents that watch for it, and the next
   * revision reads it as a note (`draft/revise.ts`), so Undo can't take it back.
   */
  answer_send_back: defineAction({
    name: "answer_send_back",
    title: "Send an answer back to drafting",
    describe: "Sends one answer's newest version back to drafting with a reason its drafter reads.",
    class: "do",
    who: "writer",
    undo: "none",
    lasting: "The answer goes back to drafting with the reason, which its drafter and the next revision read.",
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().nullish().describe("The answer's version, from the open answer on the Answers page, or null for its newest."),
      reason: z.string().trim().min(1, { error: "Say what's missing first; the drafter reads it." }).max(2000).describe("What is missing or wrong, in the person's words: the drafter reads it."),
    }),
    preview: (i, { db }) => sendBackPreview(db, i),
    editable: ["reason"],
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const found = newestOf(db, i);
      if ("ok" in found) return found;
      const r = sendBack(db, { response_item_id: found.a.response_item_id, actor_id: principal.actor_id, reason: i.reason });
      return r.ok ? { ok: true, message: "Sent back to drafting." } : { ok: false, message: r.error };
    },
  }),

  /** Refused while a blocked claim stands, and until the checks have read these exact words; a written reason rides along over contradicted claims. */
  answer_approve: defineAction({
    name: "answer_approve",
    title: "Approve an answer",
    describe: "Approves one version of an answer under the person's name, once the checks have read those exact words.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, version: z.number().int().positive(), override_reason: z.string().trim().nullish().describe("Why it is approved though a check blocks it, or null when no check blocks it.") }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      const id = found.a.response_item_id;
      // Connor, 2026-09-24: Approve requires the checks to have run on these exact words.
      if (!checkedVersions(db, [id]).has(id)) {
        return {
          ok: false,
          message: isChecking(db, id)
            ? "The checks are still reading this version. Approve it once they finish."
            : "The checks haven't run on this version, so it can't be approved yet. Run checks, then approve.",
        };
      }
      const r = approveResponse(db, { response_item_id: id, actor_id: principal.actor_id, override_reason: i.override_reason || undefined });
      return r.ok ? { ok: true, message: `Approved version ${r.response_item.version}.` } : { ok: false, message: r.error };
    },
  }),

  /** Edits never overwrite: this writes version n+1, and an approved answer goes back to review. A person's own words. */
  answer_edit: defineAction({
    name: "answer_edit",
    title: "Edit an answer's words",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, version: z.number().int().positive(), response_text: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      const r = editResponse(db, { response_item_id: found.a.response_item_id, response_text: i.response_text, actor_id: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      // Connor, 2026-09-24: checks run by themselves after every edit, sentence by sentence, charged to whoever saved it.
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: `Saved as version ${r.response_item.version}. Checking the new words now.` };
    },
  }),

  /** No draft yet: the person's own words become version 1. */
  answer_write: defineAction({
    name: "answer_write",
    title: "Write an answer in your own words",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, response_text: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = writeResponse(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, response_text: i.response_text, actor_id: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: "Saved as version 1. Checking it now." };
    },
  }),
};
