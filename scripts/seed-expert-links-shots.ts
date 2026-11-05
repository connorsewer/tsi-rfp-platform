/**
 * `DATABASE_PATH=data/expert-links.sqlite npx tsx scripts/seed-expert-links-shots.ts <out.json>`
 *
 * UI work tool for D-341's screenshots, not part of the app. The UI fixture plus four experts with
 * questions on two RFPs: one whose link works, one whose link was stopped with a question waiting, one
 * with nothing waiting, one whose link expired. Makes a super admin and a writer who can sign in, and
 * writes their sessions and one expert link to <out.json>. Refuses the live demo db. Nothing calls a model.
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { acceptInvite, firstSuperAdmin, invite } from "@/lib/auth/accounts";
import { openDb } from "@/lib/domain/db";
import { expert_pages, people, requirements, review_requests, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { makeExpertRequest } from "@/lib/review/expert-desk";
import { copyPageLink, stopPage } from "@/lib/review/expert-page";

const target = process.env.DATABASE_PATH;
const out = process.argv[2];
if (!target || !out || path.resolve(target) === path.resolve("./data/rfp.sqlite")) {
  console.error("Set DATABASE_PATH to a scratch file and name an output file. The live demo db is never touched.");
  process.exit(1);
}
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(path.resolve(target) + suffix, { force: true });
const db = openDb(target);
seedUiFixture(db);

const day = 24 * 60 * 60 * 1000;
const now = new Date();
const at = (n: number) => new Date(now.getTime() + n * day);
const rfps = db.select().from(rfp_opportunities).all().slice(0, 2);
const person = (name: string, department: string, email?: string) => db.insert(people).values({ name, department, email }).returning().get();
const mike = person("Mike Morris", "IT security");
const lisa = person("Lisa Reese", "Compliance");
const dana = person("Dana Whitfield", "Finance");
const paul = person("Paul Andrade", "Operations");

let token = "";
const ask = (rfp: number, who: string, subject: string, due: number, when = now) => {
  const rfp_id = rfps[rfp].rfp_id;
  const req = db.insert(requirements).values({ rfp_id, requirement_text: subject, normalized_requirement: subject, category: "security", source_label: `7.${Math.floor(Math.random() * 9) + 1}` }).returning().get();
  const q = db
    .insert(sme_questions)
    .values({ rfp_id, requirement_id: req.requirement_id, domain: "information_security", sme_person_id: who, subject, body: subject, status: "awaiting_response", dispatch_approved_at: when.toISOString(), dispatch_approved_by: "nikki.parker", due_at: at(due).toISOString() })
    .returning()
    .get();
  const r = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: who, requested_by: "nikki.parker", due_at: q.due_at, now: when });
  if (!r.ok) throw new Error(r.message);
  if (who === mike.person_id && r.token) token = r.token;
  return q;
};
const answer = (q: { sme_question_id: string }, text: string) => {
  db.update(sme_questions).set({ status: "answered", answer_text: text, answered_at: now.toISOString() }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
  db.update(review_requests).set({ status: "completed", completed_at: now.toISOString() }).where(eq(review_requests.target_id, q.sme_question_id)).run();
};

ask(0, mike.person_id, "How does TSI encrypt patient data at rest?", 4);
ask(0, mike.person_id, "Which tools does TSI use to watch for intrusions?", 4);
ask(1, mike.person_id, "How often does TSI test its backups?", 8);
ask(1, mike.person_id, "Who at TSI can see account holder data?", 8);
answer(ask(0, mike.person_id, "Does TSI keep audit logs for six years?", 2), "Yes. Audit logs are kept for seven years in the archive.");

ask(0, lisa.person_id, "Can TSI meet everything in Article 8 as written?", 3);
ask(1, lisa.person_id, "Is TSI licensed to collect debt in this state?", 6);
stopPage(db, { person_id: lisa.person_id, actor_id: "nikki.parker" });

answer(ask(0, dana.person_id, "What were TSI's audited revenues last year?", 2), "See the audited statements we sent in August.");

// Paul's link expired: made long ago, never moved on.
ask(1, paul.person_id, "How many staff work in the Phoenix office?", 5, at(-40));
db.update(expert_pages).set({ expires_at: at(-3).toISOString() }).where(eq(expert_pages.person_id, paul.person_id)).run();

// D-341 PR 2: Mike opened his link two days ago and Nikki copied it once; Dana's link was made before Signet kept links.
db.update(expert_pages).set({ last_opened_at: at(-2).toISOString() }).where(eq(expert_pages.person_id, mike.person_id)).run();
db.update(expert_pages).set({ token_sealed: null }).where(eq(expert_pages.person_id, dana.person_id)).run();
copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker", now: at(-1) });

const admin = firstSuperAdmin(db, { name: "Nikki Parker", email: "nikki@tsi.example", password: "a long enough password 2026" });
const neil = person("Sarah Sanchez Anderson", "Proposals", "sarah@tsi.example");
const made = invite(db, { person_id: neil.person_id, role: "writer", actor_id: "nikki.parker", email: "sarah@tsi.example" });
const writer = acceptInvite(db, { token: made.token!, password: "a long enough password 2026" });
fs.writeFileSync(out, JSON.stringify({ admin: admin.session, writer: writer.session, token, mike: mike.person_id, dana: dana.person_id, lisa: lisa.person_id }, null, 2));
console.log(`Seeded ${target}; sessions and Mike's link in ${out}.`);
