/**
 * D-337 shots only (not part of the app): after the UI fixture, an expert with three open questions on
 * Saskatchewan, and files in each state Signet's reading can be in. Writes the paths to shoot, one per
 * line as `<name> <path>`, to SHOTS_FILE. Nothing calls a model: the readings are written as rows.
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
db.update(rfp_opportunities).set({ submission_deadline: due }).where(eq(rfp_opportunities.rfp_id, SGI)).run();
const gated = new Set(db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).all().map((g) => g.id));
const reqs = db.select().from(requirements).where(eq(requirements.rfp_id, SGI)).all().filter((r) => !gated.has(r.requirement_id)).slice(0, 5);
const jen = db.insert(people).values({ name: "Jen Ortiz", department: "Operations", email: "jen@example.com" }).returning().get();
const ask = (i: number, subject: string, body: string) =>
  db
    .insert(sme_questions)
    .values({ rfp_id: SGI, requirement_id: reqs[i].requirement_id, domain: "operations", sme_person_id: jen.person_id, subject, body, status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: new Date().toISOString(), due_at: new Date(Date.now() + 3 * 86_400_000).toISOString() })
    .returning()
    .get();
const keep = ask(0, "How long we keep call recordings", "How many months do we keep call recordings? The buyer asks for at least 24 months.");
const who = ask(1, "Who may listen to recordings", "Who at TSI may listen to a call recording? The buyer wants to know if access is limited.");
const pay = ask(2, "Overtime pay rate for agents", "What is the overtime pay rate for agents? The buyer asks for the rate as a multiple of base pay.");
const route = (q: { sme_question_id: string }) => makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", requested_action: "Answer", due_at: due });
const first = route(keep);
route(who);
route(pay);
if (!first.ok || !first.token) throw new Error("no page link");

const POLICY = "Recordings are kept for 36 months and then deleted.\n\nOnly quality staff may listen to a recording. Each listen is logged.";
const file = (name: string, set: Partial<typeof expert_file_reads.$inferInsert>) => {
  const r = addExpertFile(db, { rfp_id: SGI, sme_person_id: jen.person_id, file_name: "shot.txt", buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: jen.person_id });
  if (!r.ok) throw new Error(r.message);
  db.update(expert_file_reads).set({ file_name: name, ...set }).where(eq(expert_file_reads.expert_file_read_id, r.row.expert_file_read_id)).run();
  return r.row.expert_file_read_id;
};
const read2of3 = file("Call recording policy.pdf", {
  status: "read",
  results: [
    { sme_question_id: keep.sme_question_id, answered: true, answer: "36 months", quotes: [{ text: "Recordings are kept for 36 months and then deleted.", page: 4 }] },
    { sme_question_id: who.sme_question_id, answered: true, answer: "QA", quotes: [{ text: "Only quality staff may listen to a recording.", page: 4 }, { text: "Each listen is logged.", page: 5 }] },
    { sme_question_id: pay.sme_question_id, answered: false, answer: null, quotes: [] },
  ],
});
const none = file("Holiday schedule.docx", { status: "read", results: [keep, who, pay].map((q) => ({ sme_question_id: q.sme_question_id, answered: false, answer: null, quotes: [] })) });
const reading = file("Recording policy v2.pdf", {});
const failed = file("Scanned policy.pdf", { status: "failed", failure: "no_text" });

// A question's own link, with a reading of one question.
const single = ask(3, "Do we record calls in two-party consent states", "Do we get consent before we record calls in two-party consent states?");
const link = createReviewRequest(db, { target_type: "sme_question", target_id: single.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "nikki.parker", due_at: due });
if (!link.ok) throw new Error(link.message);
const singleRead = file("Consent policy.pdf", { status: "read", results: [{ sme_question_id: single.sme_question_id, answered: true, answer: "Yes", quotes: [{ text: "Agents ask for consent at the start of every call.", page: 2 }] }] });

// An answered question with the file the expert sent, for the writer's row on Review.
const answered = ask(4, "Where recordings are stored", "Where are call recordings stored?");
db.update(sme_questions)
  .set({ status: "answered", answer_text: 'They sit in the call platform, in Canada.\n\nFrom page 4: "Recordings are kept for 36 months and then deleted."\n\nSent the file Call recording policy.pdf.', answered_at: new Date().toISOString() })
  .where(eq(sme_questions.sme_question_id, answered.sme_question_id))
  .run();
file("Call recording policy.pdf", { status: "read", sent_at: new Date().toISOString(), results: [{ sme_question_id: answered.sme_question_id, answered: true, answer: "x", quotes: [{ text: "Recordings are kept for 36 months and then deleted.", page: 4 }] }] });

const page = first.path;
const card = (id: string) => `${page}?file=${id}&rfp=${SGI}`;
fs.writeFileSync(
  process.env.SHOTS_FILE!,
  [
    `link-card ${page}`,
    `link-reading ${card(reading)}`,
    `link-found-2-of-3 ${card(read2of3)}`,
    `link-none-found ${card(none)}`,
    `link-unreadable ${card(failed)}`,
    `one-question ${link.path}`,
    `one-question-read ${link.path}?file=${singleRead}`,
    `writer-review /rfps/${SGI}/review?q=${answered.sme_question_id}`,
  ].join("\n"),
);
console.log("seeded expert file shots");
