/**
 * D-337b2 shots only (not part of the app): after the UI fixture, experts on Saskatchewan with open
 * questions and files a writer added, one expert per state. Writes the paths to shoot to SHOTS_FILE,
 * one per line as `<name> <path> [act|act]`, where an act is `click:<button name>`. Nothing calls a
 * model: the readings are written as rows.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { expert_file_reads, people, requirement_gates, requirements, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { addExpertFile } from "@/lib/review/expert-files";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const db = openDb(process.env.DATABASE_PATH!);
const due = new Date(Date.now() + 10 * 86_400_000).toISOString();
const now = new Date().toISOString();
db.update(rfp_opportunities).set({ submission_deadline: due }).where(eq(rfp_opportunities.rfp_id, SGI)).run();
const gated = new Set(db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, SGI)).all().map((g) => g.id));
const all = db.select().from(requirements).where(eq(requirements.rfp_id, SGI)).all();
const reqs = all.filter((r) => !gated.has(r.requirement_id));
let gateReq = all.find((r) => gated.has(r.requirement_id));
if (!gateReq) {
  gateReq = reqs.pop()!;
  db.insert(requirement_gates).values({ requirement_id: gateReq.requirement_id, rfp_id: SGI, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Shots", confidence: 0.9 }).run();
}
let n = 0;
const expert = (name: string) => db.insert(people).values({ name, department: "Operations", email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get();
const ask = (person_id: string, subject: string, body: string, requirement_id = reqs[n++ % reqs.length].requirement_id) =>
  db
    .insert(sme_questions)
    .values({ rfp_id: SGI, requirement_id, domain: "operations", sme_person_id: person_id, subject, body, status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: now, due_at: new Date(Date.now() + 3 * 86_400_000).toISOString() })
    .returning()
    .get();
const TEXT = "Recordings are kept for 36 months and then deleted.\n\nOnly quality staff may listen to a recording.";
const file = (person_id: string, name: string, set: Partial<typeof expert_file_reads.$inferInsert>, keep = false) => {
  const r = addExpertFile(db, { rfp_id: SGI, sme_person_id: person_id, file_name: "shot.txt", buffer: Buffer.from(TEXT), via: "writer", uploaded_by: "nikki.parker", keep });
  if (!r.ok) throw new Error(r.message);
  db.update(expert_file_reads).set({ file_name: name, ...set }).where(eq(expert_file_reads.expert_file_read_id, r.row.expert_file_read_id)).run();
  return r.row.expert_file_read_id;
};
const KEEP_LINE = { text: "Recordings are kept for 36 months and then deleted.", page: 4 };
const WHO_LINE = { text: "Only quality staff may listen to a recording.", page: null };
const none = (id: string) => ({ sme_question_id: id, answered: false, answer: null, quotes: [] });
const found = (id: string, quotes: Array<{ text: string; page: number | null }>) => ({ sme_question_id: id, answered: true, answer: "x", quotes });
const at = (q: { sme_question_id: string }) => `/rfps/${SGI}/review?q=${q.sme_question_id}`;

// Before a file.
const ana = expert("Ana Reyes");
const before = ask(ana.person_id, "How long we keep call recordings", "How many months do we keep call recordings? The buyer asks for at least 24 months.");

// Reading.
const ben = expert("Ben Clarke");
const reading = ask(ben.person_id, "How long we keep call recordings", "How many months do we keep call recordings?");
file(ben.person_id, "Call recording policy 2026.pdf", {});

// Found, and a file read for several questions (opened on the second), and not found.
const jen = expert("Jen Ortiz");
const keep = ask(jen.person_id, "How long we keep call recordings", "How many months do we keep call recordings? The buyer asks for at least 24 months.");
const who = ask(jen.person_id, "Who may listen to recordings", "Who at TSI may listen to a call recording?");
const pay = ask(jen.person_id, "Overtime pay rate for agents", "What is the overtime pay rate for agents?");
file(jen.person_id, "Call recording policy 2026 - Saskatchewan contact centre.pdf", { status: "read", ai_run_id: "shot", results: [found(keep.sme_question_id, [KEEP_LINE]), found(who.sme_question_id, [WHO_LINE]), none(pay.sme_question_id)] });

// Several files, with Remove.
const kim = expert("Kim Wong");
const many = ask(kim.person_id, "How long we keep call recordings", "How many months do we keep call recordings?");
file(kim.person_id, "Call recording policy.pdf", { status: "read", ai_run_id: "shot", results: [found(many.sme_question_id, [KEEP_LINE])] });
file(kim.person_id, "Staff access list.docx", { status: "read", ai_run_id: "shot", results: [found(many.sme_question_id, [{ text: "Recordings older than 36 months are deleted each night.", page: null }])] });
file(kim.person_id, "Holiday schedule.docx", { status: "read", ai_run_id: "shot", results: [none(many.sme_question_id)] });

// Five files: the limit.
const lou = expert("Lou Patel");
const five = ask(lou.person_id, "How long we keep call recordings", "How many months do we keep call recordings?");
["Policy part 1.pdf", "Policy part 2.pdf", "Policy part 3.pdf", "Policy part 4.pdf", "Policy part 5.pdf"].forEach((name) => file(lou.person_id, name, { status: "read", ai_run_id: "shot", results: [none(five.sme_question_id)] }));

// A failed read.
const max = expert("Max Diaz");
const failed = ask(max.person_id, "How long we keep call recordings", "How many months do we keep call recordings?");
file(max.person_id, "Scanned certificate.pdf", { status: "failed", failure: "no_text" });

// A gate question with a saved file.
const ola = expert("Ola Berg");
const gate = ask(ola.person_id, "Can TSI meet the insurance minimums", "The buyer asks for $5 million in general liability insurance. Can TSI meet this?", gateReq.requirement_id);
file(ola.person_id, "Certificate of insurance.pdf", { results: [none(gate.sme_question_id)] }, true);

// Recorded by a writer from a file the expert emailed.
const pia = expert("Pia Novak");
const done = ask(pia.person_id, "How long we keep call recordings", "How many months do we keep call recordings?");
db.update(sme_questions)
  .set({ status: "answered", answered_at: now, answer_text: "“Recordings are kept for 36 months and then deleted.” (page 4, Call recording policy.pdf)\n\nFrom the file Call recording policy.pdf that Pia Novak sent by email." })
  .where(eq(sme_questions.sme_question_id, done.sme_question_id))
  .run();
file(pia.person_id, "Call recording policy.pdf", { status: "read", ai_run_id: "shot", sent_at: now, results: [{ ...found(done.sme_question_id, [KEEP_LINE]), typed: "" }] });

fs.writeFileSync(
  process.env.SHOTS_FILE!,
  [
    `writer-before-file ${at(before)}`,
    `writer-reading ${at(reading)}`,
    `writer-found ${at(keep)}`,
    `writer-box-filled ${at(keep)} click:Put these lines in the box`,
    `writer-second-question ${at(who)}`,
    `writer-not-found ${at(pay)}`,
    `writer-several-files ${at(many)}`,
    `writer-five-limit ${at(five)} click:Add another file`,
    `writer-failed ${at(failed)}`,
    `writer-gate-saved ${at(gate)}`,
    `writer-recorded ${at(done)}`,
  ].join("\n"),
);
console.log("seeded expert file shots (D-337b2)");
