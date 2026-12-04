import { describe, expect, it, vi } from "vitest";

// D-341: every act through a link is refused for a browser signed in as someone the link does not name.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies[name] ? { value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { eq } from "drizzle-orm";
import { acceptInvite, invite } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import { people, requirements, review_requests, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { makeExpertRequest } from "@/lib/review/expert-desk";
import { entryRef } from "@/lib/review/review-links";
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { recordExpertAnswerAction, replyOnLinkAction, saveDocumentAnswerAction, sendFileAction, sendGateFilesAction } from "./actions";
import { POST as upload } from "./upload/route";

describe("acts through a link (D-341)", () => {
  it("refuses a Signet person the link does not name, and records nothing", async () => {
    const db = getDb();
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "UCLA Health", issuer_name: "UCLA", line_of_business: "HCRCM" }).returning().get();
    const mike = db.insert(people).values({ name: "Mike Morris" }).returning().get();
    const neil = db.insert(people).values({ name: "Neil Carter", email: "neil@tsi.example" }).returning().get();
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Q", normalized_requirement: "Q", category: "security", source_label: "4.1" }).returning().get();
    const q = db
      .insert(sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, domain: "information_security", sme_person_id: mike.person_id, subject: "Encryption at rest?", body: "Body", status: "awaiting_response", dispatch_approved_at: new Date().toISOString(), dispatch_approved_by: "nikki.parker" })
      .returning()
      .get();
    const made = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: mike.person_id, requested_by: "nikki.parker", due_at: null });
    if (!made.ok || !made.token) throw new Error("no link");
    const review = db.select().from(review_requests).get()!;
    const entry = entryRef(made.token, review.review_id);
    const asked = invite(db, { person_id: neil.person_id, role: "writer", actor_id: "nikki.parker", email: "neil@tsi.example" });
    jar.cookies[SESSION_COOKIE] = acceptInvite(db, { token: asked.token!, password: "a long enough password 2026" }).session!;

    const sentence = "This link is for Mike Morris. You are signed in to Signet as Neil, so you cannot answer here.";
    expect(await recordExpertAnswerAction(entry, "AES-256.")).toEqual({ ok: false, message: sentence });
    expect(await replyOnLinkAction(entry, "t", "Hello")).toEqual({ ok: false, message: sentence });
    expect(await saveDocumentAnswerAction(made.token, "d", q.sme_question_id, "AES-256.")).toEqual({ ok: false, message: sentence });
    expect(await sendFileAction(entry, rfp.rfp_id, ["f"], {})).toEqual({ ok: false, message: sentence });
    expect(await sendGateFilesAction(entry, ["f"], "", "meets")).toEqual({ ok: false, message: sentence });
    const sent = await upload(new Request(`http://x/r/${entry}/upload`, { method: "POST", headers: { "content-length": "10" }, body: "0123456789" }), { params: Promise.resolve({ token: entry }) });
    expect(sent.status).toBe(403);
    expect(await sent.json()).toEqual({ ok: false, message: sentence });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, q.sme_question_id)).get()!.answer_text).toBeNull();

    // Signed out, the same act goes through as Mike.
    delete jar.cookies[SESSION_COOKIE];
    expect((await recordExpertAnswerAction(entry, "AES-256.")).ok).toBe(true);
  });
});

describe("Send from a tab left open after the RFP closed (D-612)", () => {
  it("says the RFP is closed and records nothing", async () => {
    const db = getDb();
    delete jar.cookies[SESSION_COOKIE];
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Closed bid", issuer_name: "Issuer", line_of_business: "HCRCM" }).returning().get();
    const dana = db.insert(people).values({ name: "Dana Reed" }).returning().get();
    const lead = db.insert(people).values({ name: "Lead Writer" }).returning().get();
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Q", normalized_requirement: "Q", category: "security", source_label: "4.2" }).returning().get();
    const q = db
      .insert(sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, domain: "information_security", sme_person_id: dana.person_id, subject: "Backups?", body: "Body", status: "awaiting_response", dispatch_approved_at: new Date().toISOString(), dispatch_approved_by: lead.person_id })
      .returning()
      .get();
    const made = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: dana.person_id, requested_by: lead.person_id, due_at: null });
    if (!made.ok || !made.token) throw new Error("no link");
    const review = db.select().from(review_requests).where(eq(review_requests.target_id, q.sme_question_id)).get()!;
    const entry = entryRef(made.token, review.review_id);
    db.update(rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();

    const closed = { ok: false, message: "This RFP is closed, so nothing more is needed here. Thank you." };
    expect(await recordExpertAnswerAction(entry, "Nightly.")).toEqual(closed);
    expect(await sendFileAction(entry, rfp.rfp_id, ["f"], {})).toEqual(closed);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, q.sme_question_id)).get()!.answer_text).toBeNull();
  });
});
