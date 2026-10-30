/**
 * D-338 shots only (not part of the app): after the UI fixture, expert questions on Saskatchewan with
 * statements in each state, for writers (Review) and for the expert (their link). Writes the paths to
 * shoot to SHOTS_FILE, one per line as `<name> <path> [act|act]`. Nothing calls a model: Signet's
 * statements are written as rows.
 */
import fs from "node:fs";
import { eq, notInArray } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { expert_statements, people, requirement_gates, requirements, response_items, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { createReviewRequest, recordExpertAnswer } from "@/lib/review/review-links";
import { setStatements, statementsFor } from "@/lib/review/statements";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const db = openDb(process.env.DATABASE_PATH!);
const due = new Date(Date.now() + 10 * 86_400_000).toISOString();
const now = new Date().toISOString();
db.update(rfp_opportunities).set({ submission_deadline: due }).where(eq(rfp_opportunities.rfp_id, SGI)).run();
const gated = db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, SGI)).all().map((g) => g.id);
const answered = db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, SGI)).all().map((r) => r.id!);
const plain = db.select().from(requirements).where(eq(requirements.rfp_id, SGI)).all().filter((r) => !gated.includes(r.requirement_id) && r.kind !== "heading");
const undrafted = db.select().from(requirements).where(notInArray(requirements.requirement_id, [...answered, ...gated])).all().find((r) => r.rfp_id === SGI && r.kind !== "heading")!;

const DRAFT =
  "TSI records every inbound and outbound call on the Saskatchewan account. Recordings are kept for 36 months and then deleted. Only quality staff and the account's compliance lead may listen to a recording, and each listen is logged. Recordings are encrypted at rest and stored in Canada.";
let n = 0;
const drafted = () => {
  const req = plain[n++ % plain.length];
  db.insert(response_items).values({ rfp_id: SGI, requirement_id: req.requirement_id, version: 99, response_text: DRAFT, retrieval_snapshot_id: "shots" }).run();
  return req.requirement_id;
};
const expert = (name: string) => db.insert(people).values({ name, department: "Operations", email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get();
const ask = (person_id: string, status: "pending_dispatch_approval" | "awaiting_response", requirement_id = drafted()) =>
  db
    .insert(sme_questions)
    .values({
      rfp_id: SGI,
      requirement_id,
      domain: "operations",
      sme_person_id: person_id,
      subject: "How we keep call recordings",
      body: "The buyer asks how long TSI keeps call recordings and who may listen to them. Is the draft answer right?",
      status,
      ...(status === "awaiting_response" ? { dispatch_approved_by: "nikki.parker", dispatch_approved_at: now } : {}),
      due_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    })
    .returning()
    .get();
const SIGNET = [
  { text: "TSI records every call on this account.", source: "TSI records every inbound and outbound call on the Saskatchewan account." },
  { text: "TSI keeps recordings for 36 months, then deletes them.", source: "Recordings are kept for 36 months and then deleted." },
  { text: "Only quality staff and the compliance lead may listen to a recording.", source: "Only quality staff and the account's compliance lead may listen to a recording, and each listen is logged." },
  { text: "Recordings are encrypted and stored in Canada.", source: "Recordings are encrypted at rest and stored in Canada." },
];
const LONG = {
  text: "Only quality staff and the account's compliance lead may listen to a recording, each listen is logged with the person's name and the time, and the log is kept for the life of the contract.",
  source: "Only quality staff and the account's compliance lead may listen to a recording, and each listen is logged.",
};
/** Signet's statements as rows (no model), then a writer's own changes through the app. */
const made = (q: { sme_question_id: string }, list = SIGNET) => {
  list.forEach((s, i) => db.insert(expert_statements).values({ rfp_id: SGI, sme_question_id: q.sme_question_id, position: i, text: s.text, source: s.source, set_by: "nikki.parker", ai_run_id: "shots", created_at: now }).run());
  return statementsFor(db, q.sme_question_id);
};
const link = (q: { sme_question_id: string }, person_id: string) => {
  const r = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: person_id, requested_by: "nikki.parker", due_at: due });
  if (!r.ok) throw new Error(r.message);
  return r;
};
const review = (q: { sme_question_id: string }) => `/rfps/${SGI}/review?q=${q.sme_question_id}`;

// Writers: before any statements, with a draft and without one.
const ana = expert("Ana Reyes");
const empty = ask(ana.person_id, "pending_dispatch_approval");
const noDraft = ask(ana.person_id, "pending_dispatch_approval", undrafted.requirement_id);

// Writers: Signet's statements, one changed by a writer and one written by a writer.
const jen = expert("Jen Ortiz");
const list = ask(jen.person_id, "pending_dispatch_approval");
const [s1, s2, s3] = made(list);
setStatements(db, {
  rfp_id: SGI,
  sme_question_id: list.sme_question_id,
  statements: [
    { id: s1.id, text: s1.text },
    { id: s2.id, text: "TSI keeps recordings for 36 months, then deletes them each night." },
    { id: s3.id, text: s3.text },
    { text: "Agents cannot delete or copy a recording." },
  ],
  actor_id: "nikki.parker",
});

// Writers: sent, with none yet.
const ben = expert("Ben Clarke");
const sentNone = ask(ben.person_id, "awaiting_response");

// Answered with choices and words; answered with words only.
const kim = expert("Kim Wong");
const done = ask(kim.person_id, "awaiting_response");
const d = made(done);
const doneLink = link(done, kim.person_id);
recordExpertAnswer(db, {
  token: doneLink.token,
  answer_text: "Ask Sam in IT about the storage region. I think it moved last year.",
  statements: [
    { statement_id: d[0].id, text: d[0].text, answer: "yes" },
    { statement_id: d[1].id, text: d[1].text, answer: "change", correction: "TSI keeps recordings for 24 months on this account, then deletes them." },
    { statement_id: d[2].id, text: d[2].text, answer: "yes" },
    { statement_id: d[3].id, text: d[3].text, answer: "no" },
  ],
});
const lou = expert("Lou Patel");
const words = ask(lou.person_id, "awaiting_response");
const w = made(words);
const wordsLink = link(words, lou.person_id);
recordExpertAnswer(db, { token: wordsLink.token, answer_text: "The first two are right. I do not know about the others.", statements: [{ statement_id: w[0].id, text: w[0].text, answer: "yes" }, { statement_id: w[1].id, text: w[1].text, answer: "yes" }] });

// The expert: statements to check, one long.
const max = expert("Max Diaz");
const open = ask(max.person_id, "awaiting_response");
made(open, [SIGNET[0], SIGNET[1], LONG, SIGNET[3]]);
const openLink = link(open, max.person_id);

// The sent state, once per width (a send records the answer): another expert's link each time.
const sentLink = (k: number) => {
  const p = expert(`Sam Lee ${k}`);
  const q = ask(p.person_id, "awaiting_response");
  made(q);
  return link(q, p.person_id).path;
};
const all = (choices: string[]) => choices.map((c, i) => `check:${i}:${c}`).join("|");

fs.writeFileSync(
  process.env.SHOTS_FILE!,
  [
    `writer-make ${review(empty)}`,
    `writer-no-draft ${review(noDraft)}`,
    `writer-list ${review(list)}`,
    `writer-edit ${review(list)} click:Edit statement 2`,
    `writer-sent-none ${review(sentNone)}`,
    `writer-answered ${review(done)}`,
    `writer-not-checked ${review(words)}`,
    `expert-open ${openLink.path}`,
    `expert-change-long ${openLink.path} check:0:Yes|check:2:Change|fill:What is right?=Only quality staff may listen. The log is kept for seven years.`,
    `expert-missing ${openLink.path} check:0:Yes|check:1:No|click:Send my answer`,
    `expert-sent ${sentLink(1)} only:1280-light|${all(["Yes", "Change", "Yes", "No"])}|fill:What is right?=TSI keeps recordings for 24 months.|click:Send my answer`,
    `expert-sent ${sentLink(2)} only:400-light|${all(["Yes", "Change", "Yes", "No"])}|fill:What is right?=TSI keeps recordings for 24 months.|click:Send my answer`,
  ].join("\n"),
);
console.log("seeded statement shots (D-338)");
