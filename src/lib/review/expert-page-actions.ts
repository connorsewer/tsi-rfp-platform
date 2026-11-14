import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { people, review_requests } from "@/lib/domain/schema";
import { emailLink, linkNote } from "@/lib/email/send";
import { emailOn } from "@/lib/email/setting";
import { DESK_TARGETS } from "./review-links";
import { openPageFor, pageSummary, remakePage, stopPage } from "./expert-page";

/**
 * D-273. A person's one expert link across RFPs, from their row on People: a new one when they lost
 * theirs or it reached someone it shouldn't have, or stop it at once. Both are a person's press on a
 * card (class confirm, no Undo: a stopped link never opens again). A new link shows once, under
 * `packets`, like every expert link.
 */

const person_id = z.string().min(1).describe("The person's id, from People.");
const personRow = (db: Db, id: string) => db.select().from(people).where(eq(people.person_id, id)).get();
const openReviewIds = (db: Db, person: string) =>
  db
    .select({ id: review_requests.review_id })
    .from(review_requests)
    .where(and(eq(review_requests.reviewer_person_id, person), eq(review_requests.status, "open"), inArray(review_requests.target_type, DESK_TARGETS as never[])))
    .all()
    .map((r) => r.id);
const things = (n: number) => (n === 1 ? "1 thing" : `${n} things`);

export const EXPERT_PAGE_ACTIONS = {
  expert_page_new: defineAction({
    name: "expert_page_new",
    title: "Make a new expert link for a person",
    describe: "Makes a new expert link for a person on People who lost theirs, which stops their earlier link for every RFP and opens everything waiting for them.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ person_id }),
    person: [],
    preview: (i, { db }) => {
      const p = personRow(db, i.person_id);
      if (!p) return refusal("person_missing");
      const s = pageSummary(db, p.person_id);
      if (!s.waiting) return refuse("invalid_input", `Nothing is waiting for ${p.name}, so they need no link.`);
      const how = emailOn(db) ? "emailed to them" : "shown once to paste";
      return {
        says: `Make a new expert link for ${p.name}, ${how}. ${s.state === "none" && !s.rfp_links ? "" : "Their earlier link stops working, for every RFP on it. "}It opens the ${things(s.waiting)} waiting for them.`,
        shows: { person: p.name },
        versions: { [`expert_pages:${p.person_id}`]: digest(openPageFor(db, p.person_id)?.page_id ?? null) },
      };
    },
    refresh: () => ["/people", "/settings/people"],
    run: async (i, { db, principal }) => {
      const p = personRow(db, i.person_id);
      if (!p) return { ok: false, message: "That person is not on People." };
      const made = remakePage(db, { person_id: p.person_id, actor_id: principal.actor_id });
      if (!made.ok) return { ok: false, message: made.message };
      const mailed = await emailLink(db, {
        kind: "expert_question",
        person_id: p.person_id,
        path: made.path,
        requested_by: principal.actor_id,
        review_ids: openReviewIds(db, p.person_id),
        expires_at: made.page.expires_at,
        topic: "your new expert link",
        body: "Your earlier link stopped working. Everything TSI has asked you, on every RFP, is on this one.",
      });
      return {
        ok: true,
        message: `The earlier link stopped working. ${linkNote(mailed, made.page.token_sealed ? "Send it yourself. You can copy it again from People › Expert links." : "It is shown only this once: send it yourself.")}`,
        packets: [{ path: made.path, expires_at: made.page.expires_at, reviewer: p.name, gates: 0, emailed_to: mailed.sent ? mailed.to : null, kept: !!made.page.token_sealed }],
      };
    },
  }),

  expert_page_stop: defineAction({
    name: "expert_page_stop",
    title: "Stop a person's expert link",
    describe: "Stops a person's expert link at once for every RFP, without withdrawing anything routed to them.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "expert_page_new" },
    input: z.object({ person_id }),
    person: [],
    preview: (i, { db }) => {
      const p = personRow(db, i.person_id);
      if (!p) return refusal("person_missing");
      const s = pageSummary(db, p.person_id);
      if (s.state !== "open" && !s.rfp_links) return refuse("invalid_input", `${p.name} has no expert link that opens.`);
      return {
        says: `Stop ${p.name}'s expert link now, for every RFP. ${s.waiting ? `The ${things(s.waiting)} waiting for them stay asked; send them a new link to answer.` : "Nothing is waiting for them."}`,
        shows: { person: p.name },
        versions: { [`expert_pages:${p.person_id}`]: digest(openPageFor(db, p.person_id)?.page_id ?? null) },
      };
    },
    refresh: () => ["/people", "/settings/people"],
    run: (i, { db, principal }) => {
      const p = personRow(db, i.person_id);
      if (!p) return { ok: false, message: "That person is not on People." };
      const r = stopPage(db, { person_id: p.person_id, actor_id: principal.actor_id });
      return r.ok ? { ok: true, message: `${p.name}'s expert link stopped. It no longer opens.` } : { ok: false, message: r.message };
    },
  }),
};
