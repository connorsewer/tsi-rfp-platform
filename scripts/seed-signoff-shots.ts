/**
 * D-527 shots only (not part of the app): after the UI fixture, the SGI RFP's expert asks as the Sign-off
 * mockup has them: Joel (Legal) with one of two answered, Mike Morris (Security) with three open and one
 * late, Casey (Diverse supplier forms) with one open, and one question nobody is asked yet. Nothing calls a model.
 * It refuses the demo db and anything under the live site's data folder.
 */
import path from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, requirements, rfp_opportunities, sme_questions } from "@/lib/domain/schema";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const target = process.env.DATABASE_PATH;
if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite") || path.resolve(target).startsWith("/app/data/")) {
  console.error("Set DATABASE_PATH to a UI fixture made by scripts/seed-ui-fixture.ts. The demo db and the live site are never touched.");
  process.exit(1);
}
const db = openDb(target);
const day = 86_400_000;
const now = Date.now();
const at = (d: number) => new Date(now + d * day).toISOString();
db.update(rfp_opportunities).set({ submission_deadline: at(9) }).where(eq(rfp_opportunities.rfp_id, SGI)).run();
const reqs = db.select().from(requirements).where(eq(requirements.rfp_id, SGI)).all().filter((r) => r.kind === "question");
if (reqs.length < 8) throw new Error("The UI fixture has too few questions on SGI.");

const person = (name: string, department: string) => db.insert(people).values({ name, department, email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get();
const joel = person("Joel Smith", "Legal");
const mike = person("Mike Morris", "Security");
const casey = person("Casey Lee", "Diverse supplier forms");

let i = 0;
const ask = (who: { person_id: string } | null, subject: string, set: Partial<typeof sme_questions.$inferInsert> = {}) =>
  db
    .insert(sme_questions)
    .values({
      rfp_id: SGI,
      requirement_id: reqs[i++].requirement_id,
      domain: "general",
      sme_person_id: who?.person_id ?? null,
      subject,
      body: subject,
      status: "awaiting_response",
      dispatch_approved_by: "nikki.parker",
      dispatch_approved_at: at(-4),
      due_at: at(2),
      ...set,
    })
    .run();

ask(joel, "Licensed to collect in every province where accounts are placed", { status: "answered", answered_at: at(-1), answer_text: "We meet this." });
ask(joel, "Does Legal accept the 12-month fee cap in Schedule A 7.2?");
ask(mike, "Describe multi-factor authentication for all administrative access");
ask(mike, "Data stays in Canada at rest");
ask(mike, "Annual penetration test by an outside firm", { status: "overdue", due_at: at(-2) });
ask(casey, "Complete the diverse supplier declaration (Form 5)", { due_at: at(3) });
ask(null, "Describe your client reporting portal", { status: "pending_dispatch_approval", dispatch_approved_by: null, dispatch_approved_at: null, due_at: null });
