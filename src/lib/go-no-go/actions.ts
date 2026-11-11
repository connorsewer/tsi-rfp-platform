import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { latestPackage } from "@/lib/decide/context";
import { canMakeGoNoGo } from "@/lib/decide/go-no-go";
import { refuse } from "@/lib/actions/refusal";
import { eq } from "drizzle-orm";
import { people, review_requests } from "@/lib/domain/schema";
import { crm } from "@/lib/crm/zoho";
import { addGoNoGoNote, previewGoNoGoNote } from "./crm-note";
import { shareGoNoGo, unshareGoNoGo } from "./share";
import { goNoGoVersion, latestGoNoGo, makeGoNoGo } from "./store";

/**
 * The go/no-go summary's acts, defined once. Making a version is a do act: it
 * reads the app's own records, calls no model and sends nothing. It has no reverse, since a
 * version may already be linked or downloaded, so Ask puts it on a card (D-181's press rule).
 */
type Said = { ok: boolean; message: string; sequence?: number };
/** The link's path is the token: it is returned to the person who made it, once, and kept nowhere. */
type Linked = Said & { path?: string; expires_at?: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;

export const GO_NO_GO_ACTIONS = {
  go_no_go_make: defineAction({
    name: "go_no_go_make",
    title: "Make the go/no-go summary",
    describe: "Freezes a one-page go/no-go summary of the RFP from its decision package, fields, gates, past bids and decision, for a sales or executive reader.",
    class: "do",
    who: "writer",
    undo: "none",
    // A no pursue closes the RFP; its summary is still worth making.
    closedOk: true,
    input: z.object({ rfp_id }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/decision`],
    lasting: "A new version of the summary is kept beside the earlier ones, and anything already shared keeps showing its own.",
    preview: (i, { db }) => {
      if (!canMakeGoNoGo(db, i.rfp_id)) return refuse("invalid_input", "There is nothing to summarize yet. The summary opens once the decision package is made or a decision is recorded.");
      const pkg = latestPackage(db, i.rfp_id);
      const last = latestGoNoGo(db, i.rfp_id);
      return {
        says: pkg ? `Make the go/no-go summary from decision package version ${pkg.version}` : "Make the go/no-go summary from the decision on record",
        versions: { "triage_decision_packages:latest": pkg?.version ?? 0, "go_no_go:latest": last?.sequence ?? 0 },
      };
    },
    run: (i, { db, principal }): Said => {
      const r = makeGoNoGo(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, correlation_id: principal.correlation_id });
      if (!r.ok) return r;
      return { ok: true, message: "Summary made. Earlier versions are kept.", sequence: r.version.sequence };
    },
  }),

  /**
   * Shares one frozen version with one person on the People list, by a link they read with no
   * account (D-018, D-176). A link reaches someone outside the app, so it is a confirm act: Ask
   * never makes one on its own. It works on a closed RFP (D-181).
   */
  go_no_go_link: defineAction({
    name: "go_no_go_link",
    title: "Share the go/no-go summary",
    describe: "Makes a read-only link to one version of the go/no-go summary for one person on the People list; their earlier link for this RFP stops working.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "go_no_go_unlink" },
    closedOk: true,
    input: z.object({ rfp_id, person_id: z.string().min(1, { error: "Choose a person." }).describe("The person's id, from the People list."), sequence: z.number().int().positive().nullish().describe("The summary version, or null for the newest.") }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/decision/summary`],
    person: [],
    preview: (i, { db }) => {
      const version = i.sequence == null ? latestGoNoGo(db, i.rfp_id) : goNoGoVersion(db, i.rfp_id, i.sequence);
      if (!version) return refuse("invalid_input", "Make the summary first. A link shares one version of it.");
      const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, i.person_id)).get();
      if (!person) return refuse("invalid_input", "Choose someone on the People list.");
      return { says: `Share the go/no-go summary with ${person.name} by a read-only link`, versions: { "go_no_go:shared": version.sequence } };
    },
    run: (i, { db, principal }): Linked => {
      const r = shareGoNoGo(db, { rfp_id: i.rfp_id, person_id: i.person_id, sequence: i.sequence ?? undefined, requested_by: principal.actor_id });
      if (!r.ok) return r;
      return { ok: true, message: `Link made for ${r.to_name}. Nothing was sent.`, sequence: r.sequence, path: r.path, expires_at: r.expires_at };
    },
  }),

  /**
   * Withdraws a summary link: it stops opening at once for the person holding it, outside the app,
   * so it is a confirm act like making one. Safe on a closed RFP too.
   */
  go_no_go_unlink: defineAction({
    name: "go_no_go_unlink",
    title: "Withdraw a go/no-go summary link",
    describe: "Withdraws one link to the RFP's go/no-go summary so it no longer opens.",
    class: "confirm",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, review_id: z.string().min(1).describe("The link's id, from the summary page's list.") }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/decision/summary`],
    person: [],
    preview: (i, { db }) => {
      const row = db.select().from(review_requests).where(eq(review_requests.review_id, i.review_id)).get();
      if (!row || row.target_type !== "go_no_go_summary" || row.target_id !== i.rfp_id || row.status !== "open") return refuse("invalid_input", "Only an open link to this summary can be withdrawn.");
      const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, row.reviewer_person_id)).get();
      return { says: `Withdraw ${person ? `${person.name}'s` : "the"} link to the summary`, versions: { [`review_requests:${row.review_id}`]: row.status } };
    },
    run: (i, { db, principal }): Said => unshareGoNoGo(db, { rfp_id: i.rfp_id, review_id: i.review_id, actor_id: principal.actor_id }),
  }),

  /**
   * D-179. Adds the summary to the RFP's CRM record as a note, and to its deal when ticked, after a
   * person reads the exact text and presses. It leaves the app, so it is a confirm act; it never
   * runs on a closed RFP, and every stop on CRM write-back stops it (`crm-note.ts`).
   */
  go_no_go_note: defineAction({
    name: "go_no_go_note",
    title: "Add the go/no-go summary to the CRM",
    describe: "Adds the go/no-go summary as a note on the RFP's CRM record, and on its deal when asked; it changes no CRM field.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, deal: z.boolean().describe("Also add it to the RFP's deal."), sequence: z.number().int().positive().nullish().describe("The summary version, or null for the newest.") }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/decision/summary`],
    person: [],
    preview: (i, { db }) => {
      const p = previewGoNoGoNote(db, { rfp_id: i.rfp_id, sequence: i.sequence ?? undefined });
      if (!p.ok) return refuse("invalid_input", p.message);
      const deal = i.deal && p.preview.targets.deal_id ? " and its deal" : "";
      return {
        says: `Add the go/no-go summary as a note on the RFP's CRM record${deal}`,
        shows: { title: p.preview.title, body: p.preview.body, before: p.preview.before },
        versions: { "go_no_go:noted": p.preview.version.sequence },
      };
    },
    run: (i, { db, principal }) => addGoNoGoNote(db, crm(), { rfp_id: i.rfp_id, actor_id: principal.actor_id, deal: i.deal, sequence: i.sequence ?? undefined, correlation_id: principal.correlation_id }),
  }),
};
