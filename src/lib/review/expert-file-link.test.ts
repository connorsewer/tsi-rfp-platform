import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_file_reads, jobs, people, requirement_gates, requirements, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { makeExpertRequest } from "./expert-desk";
import { createReviewRequest } from "./review-links";
import { addFileOnLink, fileReading, fileScope, sendFileOnLink, sendGateFiles } from "./expert-file-link";
import { addExpertFile } from "./expert-files";

const T0 = new Date("2026-10-29T16:00:00.000Z");
const days = (n: number) => new Date(T0.getTime() + n * 24 * 60 * 60 * 1000);
const POLICY = "Recordings are kept for 36 months and then deleted.\n\nOnly quality staff may listen to a recording.";

let roots: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  roots = [];
});
/** Files land under the working folder, as on the server: a test keeps them in its own. */
const inTmp = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "expert-file-link-"));
  roots.push(r);
  process.chdir(r);
};

/** Never called in these tests: the reading is queued, not run. */
const gateway = {
  async generate() {
    throw new Error("not in this test");
  },
  async judge() {
    throw new Error("not in this test");
  },
} as unknown as AiGateway;

function seed(deadline = days(10).toISOString()) {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", submission_deadline: deadline }).returning().get();
  const jen = db.insert(people).values({ name: "Jen Ortiz", department: "Operations" }).returning().get();
  const req = (label: string) => db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Text", normalized_requirement: "text", category: "operations", source_label: label }).returning().get();
  const ask = (subject: string, label: string) =>
    db
      .insert(sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req(label).requirement_id, domain: "operations", sme_person_id: jen.person_id, subject, body: subject, status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: T0.toISOString(), due_at: days(3).toISOString() })
      .returning()
      .get();
  const keep = ask("How long we keep recordings", "#40");
  const who = ask("Who may listen", "#41");
  const pay = ask("Overtime pay rate", "#42");
  const route = (q: { sme_question_id: string }) =>
    makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", requested_action: "Answer", due_at: days(3).toISOString(), now: T0 });
  return { db, rfp, jen, keep, who, pay, route };
}

describe("What an expert's link may send a file for (D-337)", () => {
  it("a person's page reads against the open questions on one RFP card, and only with that card named", () => {
    const { db, rfp, keep, who, pay, route } = seed();
    const first = route(keep);
    route(who);
    route(pay);
    if (!first.ok || !first.token) throw new Error("link");
    expect(fileScope(db, first.token, null, T0)).toMatchObject({ ok: false });
    const scope = fileScope(db, first.token, rfp.rfp_id, T0);
    if ("ok" in scope) throw new Error(scope.message);
    expect(scope).toMatchObject({ rfp_id: rfp.rfp_id, requester: "nikki.parker" });
    expect(scope.questions.map((q) => q.sme_question_id).sort()).toEqual([keep.sme_question_id, who.sme_question_id, pay.sme_question_id].sort());
  });

  it("leaves out a gate's question: only the expert's own word passes a gate", () => {
    const { db, rfp, keep, who, route } = seed();
    db.insert(requirement_gates).values({ requirement_id: who.requirement_id!, rfp_id: rfp.rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "r", confidence: 0.9 }).run();
    const made = route(keep);
    route(who);
    if (!made.ok || !made.token) throw new Error("link");
    const scope = fileScope(db, made.token, rfp.rfp_id, T0);
    if ("ok" in scope) throw new Error(scope.message);
    expect(scope.questions.map((q) => q.sme_question_id)).toEqual([keep.sme_question_id]);
  });

  it("a question's own link reads against that question; a spent link or a past-deadline RFP takes no file", () => {
    const { db, rfp, jen, keep } = seed(days(1).toISOString());
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: keep.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", due_at: days(1).toISOString(), now: T0 });
    if (!link.ok) throw new Error("link");
    const scope = fileScope(db, link.token, null, T0);
    if ("ok" in scope) throw new Error(scope.message);
    expect(scope.questions).toEqual([{ sme_question_id: keep.sme_question_id, token: link.token }]);
    expect(fileScope(db, link.token, null, days(2))).toMatchObject({ ok: false });
    db.update(rfp_opportunities).set({ submission_deadline: days(10).toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(fileScope(db, "not-a-real-token-at-all-0000", null, T0)).toMatchObject({ ok: false });
  });
});

describe("Sending a file on a link (D-337)", () => {
  it("keeps the file, queues the reading charged to who sent the link, and records nothing yet", () => {
    inTmp();
    const { db, rfp, keep, who, route } = seed();
    const made = route(keep);
    route(who);
    if (!made.ok || !made.token) throw new Error("link");
    const r = addFileOnLink(db, gateway, { token: made.token, rfp_id: rfp.rfp_id, file_name: "Recording policy.txt", buffer: Buffer.from(POLICY), now: T0 });
    if (!r.ok) throw new Error(r.message);
    const [job] = db.select().from(jobs).all();
    expect(job).toMatchObject({ kind: "expert_file_read", rfp_id: rfp.rfp_id });
    expect(job.payload).toMatchObject({ expert_file_read_id: r.row.expert_file_read_id, spend_owner: "nikki.parker", via: "button" });
    expect(db.select().from(sme_questions).all().every((q) => q.status === "awaiting_response")).toBe(true);
  });

  it("records the expert's lines and the file's own lines, never Signet's answer, and leaves a blank question open", () => {
    inTmp();
    const { db, rfp, jen, keep, who, pay, route } = seed();
    const made = route(keep);
    route(who);
    route(pay);
    if (!made.ok || !made.token) throw new Error("link");
    const added = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: "Recording policy.txt", buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: jen.person_id, now: T0 });
    if (!added.ok) throw new Error(added.message);
    db.update(expert_file_reads)
      .set({
        status: "read",
        results: [
          { sme_question_id: keep.sme_question_id, answered: true, answer: "SIGNET-WORDS", quotes: [{ text: "Recordings are kept for 36 months and then deleted.", page: null }] },
          { sme_question_id: who.sme_question_id, answered: false, answer: null, quotes: [] },
          { sme_question_id: pay.sme_question_id, answered: false, answer: null, quotes: [] },
        ],
      })
      .where(eq(expert_file_reads.expert_file_read_id, added.row.expert_file_read_id))
      .run();

    const scope = fileScope(db, made.token, rfp.rfp_id, T0);
    if ("ok" in scope) throw new Error(scope.message);
    const view = fileReading(db, scope, [added.row.expert_file_read_id])!;
    expect(view).toMatchObject({ status: "read", found: 1, sent: false });
    expect(view.rows.find((r) => r.sme_question_id === keep.sme_question_id)).toMatchObject({ name: "#40: How long we keep recordings", found: true });
    expect(JSON.stringify(view)).not.toContain("SIGNET-WORDS");

    const sent = sendFileOnLink(db, { token: made.token, rfp_id: rfp.rfp_id, expert_file_read_ids: [added.row.expert_file_read_id], lines: { [who.sme_question_id]: "Only the QA team." }, now: T0 });
    expect(sent).toMatchObject({ ok: true, message: "Sent. 2 replies are recorded, and 1 question is still waiting." });
    const q = (id: string) => db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()!;
    expect(q(keep.sme_question_id)).toMatchObject({ status: "answered", answer_text: 'From the file: "Recordings are kept for 36 months and then deleted."\n\nSent the file Recording policy.txt.' });
    expect(q(who.sme_question_id).answer_text).toBe("Only the QA team.\n\nSent the file Recording policy.txt.");
    expect(q(pay.sme_question_id).status).toBe("awaiting_response");
    expect(q(keep.sme_question_id).answer_text).not.toContain("SIGNET-WORDS");
    const recorded = db.select().from(workflow_events).where(eq(workflow_events.event_type, "review_request.recorded")).all();
    expect(recorded.map((e) => (e.metadata as { expert_file_read_ids?: string[] }).expert_file_read_ids)).toEqual([[added.row.expert_file_read_id], [added.row.expert_file_read_id]]);
    expect(sendFileOnLink(db, { token: made.token, rfp_id: rfp.rfp_id, expert_file_read_ids: [added.row.expert_file_read_id], lines: {}, now: T0 })).toMatchObject({ ok: false, message: "This file is already sent." });
  });

  it("sends the file without a reading while Signet is still reading, and refuses another person's file", () => {
    inTmp();
    const { db, rfp, jen, keep, route } = seed();
    const made = route(keep);
    if (!made.ok || !made.token) throw new Error("link");
    const other = db.insert(people).values({ name: "Sam Lee" }).returning().get();
    const theirs = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: other.person_id, file_name: "x.txt", buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: other.person_id, now: T0 });
    const mine = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: "Policy.txt", buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: jen.person_id, now: T0 });
    if (!theirs.ok || !mine.ok) throw new Error("file");
    expect(sendFileOnLink(db, { token: made.token, rfp_id: rfp.rfp_id, expert_file_read_ids: [theirs.row.expert_file_read_id], lines: {}, now: T0 })).toMatchObject({ ok: false });
    expect(sendFileOnLink(db, { token: made.token, rfp_id: rfp.rfp_id, expert_file_read_ids: [mine.row.expert_file_read_id], lines: {}, now: T0 })).toMatchObject({ ok: true });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, keep.sme_question_id)).get()!.answer_text).toBe("Sent the file Policy.txt.");
    const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, mine.row.expert_file_read_id)).get()!;
    expect(row.sent_at).toBe(T0.toISOString());
    expect(row.results).toEqual([{ sme_question_id: keep.sme_question_id, answered: false, answer: null, quotes: [], typed: "" }]);
  });
});

describe("Several files in one reply, and a gate's supporting files (D-337b1)", () => {
  const readAs = (db: Db, id: string, results: NonNullable<typeof expert_file_reads.$inferSelect.results>) =>
    db.update(expert_file_reads).set({ status: "read", results }).where(eq(expert_file_reads.expert_file_read_id, id)).run();

  it("reads each file, names the file on each line, and keeps what the expert typed as typed", () => {
    inTmp();
    const { db, rfp, jen, keep, who, route } = seed();
    const made = route(keep);
    route(who);
    if (!made.ok || !made.token) throw new Error("link");
    const add = (name: string) => {
      const r = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: name, buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: jen.person_id, now: T0 });
      if (!r.ok) throw new Error(r.message);
      return r.row.expert_file_read_id;
    };
    const a = add("Policy.txt");
    const b = add("Staff list.txt");
    readAs(db, a, [{ sme_question_id: keep.sme_question_id, answered: true, answer: "x", quotes: [{ text: "Recordings are kept for 36 months.", page: 4 }] }]);
    readAs(db, b, [{ sme_question_id: who.sme_question_id, answered: true, answer: "x", quotes: [{ text: "Only quality staff may listen.", page: null }] }]);
    const scope = fileScope(db, made.token, rfp.rfp_id, T0);
    if ("ok" in scope) throw new Error(scope.message);
    const view = fileReading(db, scope, [a, b, "not-theirs"])!;
    expect(view.files.map((f) => f.file_name)).toEqual(["Policy.txt", "Staff list.txt"]);
    expect(view.rows.find((r) => r.sme_question_id === keep.sme_question_id)!.quotes).toEqual([{ text: "Recordings are kept for 36 months.", page: 4, file_name: "Policy.txt" }]);

    const typed = 'From page 2: "not a quote"\n\nSee the second file.';
    const sent = sendFileOnLink(db, { token: made.token, rfp_id: rfp.rfp_id, expert_file_read_ids: [a, b], lines: { [keep.sme_question_id]: typed }, now: T0 });
    expect(sent).toMatchObject({ ok: true, sent: [keep.sme_question_id, who.sme_question_id] });
    const q = (id: string) => db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()!;
    expect(q(keep.sme_question_id).answer_text).toBe(`${typed}\n\nFrom page 4 of Policy.txt: "Recordings are kept for 36 months."\n\nSent the files Policy.txt and Staff list.txt.`);
    expect(q(who.sme_question_id).answer_text).toBe('From Staff list.txt: "Only quality staff may listen."\n\nSent the files Policy.txt and Staff list.txt.');
    const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, a)).get()!;
    expect(row.results!.find((r) => r.sme_question_id === keep.sme_question_id)!.typed).toBe(typed);
  });

  it("takes at most five files in one reply", () => {
    inTmp();
    const { db, rfp, jen, keep, route } = seed();
    const made = route(keep);
    if (!made.ok || !made.token) throw new Error("link");
    const ids = Array.from({ length: 6 }, (_, i) => {
      const r = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: `f${i}.txt`, buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: jen.person_id, now: T0 });
      if (!r.ok) throw new Error(r.message);
      return r.row.expert_file_read_id;
    });
    expect(sendFileOnLink(db, { token: made.token, rfp_id: rfp.rfp_id, expert_file_read_ids: ids, lines: {}, now: T0 })).toMatchObject({ ok: false, message: "You can send up to 5 files in one reply. Remove a file to add another." });
  });

  it("keeps a gate's supporting files unread, and records nothing without the expert's own verdict", () => {
    inTmp();
    const { db, rfp, jen, who } = seed();
    db.insert(requirement_gates).values({ requirement_id: who.requirement_id!, rfp_id: rfp.rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "r", confidence: 0.9 }).run();
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: who.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", due_at: days(3).toISOString(), now: T0 });
    if (!link.ok) throw new Error("link");
    expect(fileScope(db, link.token, null, T0)).toMatchObject({ questions: [] });
    const added = addFileOnLink(db, gateway, { token: link.token, file_name: "Certificate.txt", buffer: Buffer.from(POLICY), gate: true, now: T0 });
    if (!added.ok) throw new Error(added.message);
    expect(added.row.status).toBe("kept");
    expect(db.select().from(jobs).all()).toEqual([]);
    const ids = [added.row.expert_file_read_id];
    expect(sendGateFiles(db, { token: link.token, verdict: null, note: "", expert_file_read_ids: ids, now: T0 })).toMatchObject({ ok: false, message: "Choose We meet this, We cannot meet this as written, or This is not ours first." });
    expect(sendGateFiles(db, { token: link.token, verdict: "cannot", note: " ", expert_file_read_ids: ids, now: T0 })).toMatchObject({ ok: false });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, who.sme_question_id)).get()!.status).toBe("awaiting_response");
    expect(sendGateFiles(db, { token: link.token, verdict: "meets", note: "", expert_file_read_ids: ids, now: T0 })).toMatchObject({ ok: true });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, who.sme_question_id)).get()!.answer_text).toBe("We meet this.\n\nSent the file Certificate.txt.");
    const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, added.row.expert_file_read_id)).get()!;
    expect(row).toMatchObject({ status: "kept", sent_at: T0.toISOString(), ai_run_id: null });
    // A gate file never rides a question's reply, and a question's file never rides a gate's.
    expect(addFileOnLink(db, gateway, { token: link.token, file_name: "x.txt", buffer: Buffer.from(POLICY), now: T0 })).toMatchObject({ ok: false });
  });
});
