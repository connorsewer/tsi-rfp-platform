/**
 * D-337b1 shots only (not part of the app): after the UI fixture, an expert with three open questions
 * and a gate on Saskatchewan, and files for a reply with several files and a gate's supporting files.
 * Writes the paths to shoot to SHOTS_FILE, one per line as `<name> <path> [act|act]`, where an act is
 * `click:<button name>`. Nothing calls a model: the readings are written as rows.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { expert_file_reads, people, requirement_gates, requirements, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { makeExpertRequest } from "@/lib/review/expert-desk";
import { createReviewRequest } from "@/lib/review/review-links";
import { addExpertFile } from "@/lib/review/expert-files";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const db = openDb(process.env.DATABASE_PATH!);
const due = new Date(Date.now() + 10 * 86_400_000).toISOString();
const now = new Date().toISOString();
db.update(rfp_opportunities).set({ submission_deadline: due }).where(eq(rfp_opportunities.rfp_id, SGI)).run();
const gated = new Set(db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, SGI)).all().map((g) => g.id));
const all = db.select().from(requirements).where(eq(requirements.rfp_id, SGI)).all();
const reqs = all.filter((r) => !gated.has(r.requirement_id)).slice(0, 6);
let gateReq = all.find((r) => gated.has(r.requirement_id));
if (!gateReq) {
  gateReq = all.filter((r) => !gated.has(r.requirement_id))[7];
  db.insert(requirement_gates).values({ requirement_id: gateReq.requirement_id, rfp_id: SGI, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Shots", confidence: 0.9 }).run();
}
const jen = db.insert(people).values({ name: "Jen Ortiz", department: "Operations", email: "jen@example.com" }).returning().get();
const ask = (requirement_id: string, subject: string, body: string) =>
  db
    .insert(sme_questions)
    .values({ rfp_id: SGI, requirement_id, domain: "operations", sme_person_id: jen.person_id, subject, body, status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: now, due_at: new Date(Date.now() + 3 * 86_400_000).toISOString() })
    .returning()
    .get();
const keep = ask(reqs[0].requirement_id, "How long we keep call recordings", "How many months do we keep call recordings? The buyer asks for at least 24 months.");
const who = ask(reqs[1].requirement_id, "Who may listen to recordings", "Who at TSI may listen to a call recording? The buyer wants to know if access is limited.");
const pay = ask(reqs[2].requirement_id, "Overtime pay rate for agents", "What is the overtime pay rate for agents? The buyer asks for the rate as a multiple of base pay.");
const route = (q: { sme_question_id: string }) => makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", requested_action: "Answer", due_at: due });
const first = route(keep);
route(who);
route(pay);
if (!first.ok || !first.token) throw new Error("no page link");

const TEXT = "Recordings are kept for 36 months and then deleted.\n\nOnly quality staff may listen to a recording.";
const file = (name: string, set: Partial<typeof expert_file_reads.$inferInsert>, keepIt = false) => {
  const r = addExpertFile(db, { rfp_id: SGI, sme_person_id: jen.person_id, file_name: "shot.txt", buffer: Buffer.from(TEXT), via: "expert_link", uploaded_by: jen.person_id, keep: keepIt });
  if (!r.ok) throw new Error(r.message);
  db.update(expert_file_reads).set({ file_name: name, ...set }).where(eq(expert_file_reads.expert_file_read_id, r.row.expert_file_read_id)).run();
  return r.row.expert_file_read_id;
};
const nothing = (qs: Array<{ sme_question_id: string }>) => qs.map((q) => ({ sme_question_id: q.sme_question_id, answered: false, answer: null, quotes: [] }));
const policy = file("Call recording policy 2026 - Saskatchewan contact centre.pdf", {
  status: "read",
  results: [{ sme_question_id: keep.sme_question_id, answered: true, answer: "x", quotes: [{ text: "Recordings are kept for 36 months and then deleted.", page: 4 }] }, ...nothing([who, pay])],
});
const staff = file("Staff access list.docx", {
  status: "read",
  results: [{ sme_question_id: who.sme_question_id, answered: true, answer: "x", quotes: [{ text: "Only quality staff may listen to a recording.", page: null }] }, ...nothing([keep, pay])],
});
const reading = file("Recording policy v2.pdf", {});
const failed = file("Scanned certificate.pdf", { status: "failed", failure: "no_text" });
const holiday = file("Holiday schedule.docx", { status: "read", results: nothing([keep, who, pay]) });

// A gate question's own link, with two supporting files kept.
const gate = ask(gateReq.requirement_id, "Can TSI meet the insurance minimums", "The buyer asks for $5 million in general liability insurance. Can TSI meet this?");
const gateLink = createReviewRequest(db, { target_type: "sme_question", target_id: gate.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", due_at: due });
if (!gateLink.ok) throw new Error(gateLink.message);
const cert = file("Certificate of insurance.pdf", {}, true);
const letter = file("Broker letter.pdf", {}, true);

// Writer's view: an answer sent with two files, and a gate answer sent with a kept file.
const sentAt = now;
const answered = ask(reqs[3].requirement_id, "Where recordings are stored", "Where are call recordings stored?");
db.update(sme_questions)
  .set({ status: "answered", answered_at: sentAt, answer_text: 'They sit in the call platform, in Canada.\n\nFrom page 4 of Call recording policy.pdf: "Recordings are kept for 36 months and then deleted."\n\nSent the files Call recording policy.pdf and Data map.xlsx.' })
  .where(eq(sme_questions.sme_question_id, answered.sme_question_id))
  .run();
file("Call recording policy.pdf", { status: "read", sent_at: sentAt, results: [{ sme_question_id: answered.sme_question_id, answered: true, answer: "x", quotes: [{ text: "Recordings are kept for 36 months and then deleted.", page: 4 }], typed: "They sit in the call platform, in Canada." }] });
file("Data map.xlsx", { status: "read", sent_at: sentAt, results: [{ sme_question_id: answered.sme_question_id, answered: false, answer: null, quotes: [], typed: "They sit in the call platform, in Canada." }] });
const gateDone = ask(reqs[4].requirement_id, "Can TSI meet the data residency rule", "The buyer requires all data to stay in Canada. Can TSI meet this?");
db.update(sme_questions)
  .set({ status: "answered", answered_at: sentAt, answer_text: "We meet this.\n\nSent the file Data residency statement.pdf." })
  .where(eq(sme_questions.sme_question_id, gateDone.sme_question_id))
  .run();
file("Data residency statement.pdf", { sent_at: sentAt, results: [{ sme_question_id: gateDone.sme_question_id, answered: false, answer: null, quotes: [], typed: "We meet this." }] }, true);

// The sent state, once per width (a send records the answers): another expert's card each time.
const sentCard = (n: number) => {
  const sam = db.insert(people).values({ name: `Sam Lee ${n}`, department: "Operations" }).returning().get();
  const q1 = db.insert(sme_questions).values({ rfp_id: SGI, requirement_id: reqs[5].requirement_id, domain: "operations", sme_person_id: sam.person_id, subject: "How long we keep call recordings", body: "How many months?", status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: now, due_at: due }).returning().get();
  const q2 = db.insert(sme_questions).values({ rfp_id: SGI, requirement_id: reqs[1].requirement_id, domain: "operations", sme_person_id: sam.person_id, subject: "Who may listen to recordings", body: "Who may listen?", status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: now, due_at: due }).returning().get();
  const a = makeExpertRequest(db, { target_type: "sme_question", target_id: q1.sme_question_id, reviewer_person_id: sam.person_id, requested_by: "nikki.parker", requested_action: "Answer", due_at: due });
  makeExpertRequest(db, { target_type: "sme_question", target_id: q2.sme_question_id, reviewer_person_id: sam.person_id, requested_by: "nikki.parker", requested_action: "Answer", due_at: due });
  if (!a.ok || !a.token) throw new Error("no sent link");
  const f = (name: string, qid: string) => {
    const r = addExpertFile(db, { rfp_id: SGI, sme_person_id: sam.person_id, file_name: "shot.txt", buffer: Buffer.from(TEXT), via: "expert_link", uploaded_by: sam.person_id });
    if (!r.ok) throw new Error(r.message);
    db.update(expert_file_reads)
      .set({ file_name: name, status: "read", results: [{ sme_question_id: qid, answered: true, answer: "x", quotes: [{ text: "Recordings are kept for 36 months and then deleted.", page: 4 }] }] })
      .where(eq(expert_file_reads.expert_file_read_id, r.row.expert_file_read_id))
      .run();
    return r.row.expert_file_read_id;
  };
  return `${a.path}?file=${f("Call recording policy.pdf", q1.sme_question_id)},${f("Staff access list.docx", q2.sme_question_id)}&rfp=${SGI}`;
};

const page = first.path;
const card = (ids: string[]) => `${page}?file=${ids.join(",")}&rfp=${SGI}`;
fs.writeFileSync(
  process.env.SHOTS_FILE!,
  [
    `link-three-files-reading ${card([policy, staff, reading])}`,
    `link-one-failed ${card([policy, staff, failed])}`,
    `link-five-limit ${card([policy, staff, failed, holiday, reading])} click:Add another file`,
    `link-removed-while-reading ${card([policy, reading])} click:Remove Recording policy v2.pdf`,
    `gate-two-files ${gateLink.path}?file=${cert},${letter}`,
    `gate-file-no-verdict ${gateLink.path}?file=${cert} click:Send my answer`,
    `writer-two-files /rfps/${SGI}/review?q=${answered.sme_question_id}`,
    `writer-gate-file /rfps/${SGI}/review?q=${gateDone.sme_question_id}`,
    `link-sent ${sentCard(1)} only:1280-light|click:Send my reply`,
    `link-sent ${sentCard(2)} only:400-light|click:Send my reply`,
  ].join("\n"),
);
console.log("seeded expert file shots (D-337b1)");
