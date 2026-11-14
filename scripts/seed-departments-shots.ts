/**
 * `DATABASE_PATH=data/departments.sqlite npx tsx scripts/seed-departments-shots.ts <out.json>`
 *
 * UI work tool for D-408's screenshots, not part of the app. The UI fixture plus a few experts in departments:
 * Finance with three members (one only for TSI Canada), Compliance and legal with two, HR with one, IT empty, and one
 * person in two departments. Makes a super admin, a writer and a viewer who can sign in, and writes their sessions to <out.json>.
 * Refuses the live demo db. Nothing calls a model.
 */
import fs from "node:fs";
import path from "node:path";
import { acceptInvite, firstSuperAdmin, invite } from "@/lib/auth/accounts";
import { openDb } from "@/lib/domain/db";
import { and, eq } from "drizzle-orm";
import { accounts, department_asks, people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { sendToDepartment } from "@/lib/people/department-asks";
import { settleRfp } from "@/lib/review/gate-verdicts";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { activeDepartments, addMember, createDepartment } from "@/lib/people/departments";

const target = process.env.DATABASE_PATH;
const out = process.argv[2];
if (!target || !out || path.resolve(target) === path.resolve("./data/rfp.sqlite")) {
  console.error("Set DATABASE_PATH to a scratch file and name an output file. The live demo db is never touched.");
  process.exit(1);
}
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(path.resolve(target) + suffix, { force: true });
const db = openDb(target);
seedUiFixture(db);

const person = (name: string, title: string, department: string | null, email?: string) => db.insert(people).values({ name, title, department, email }).returning().get();
const sandy = person("Sandy Ortiz", "Controller", "Finance & Accounting");
const ernest = person("Ernest Kim", "CFO", "Finance");
const angela = person("Angela Ruiz", "Finance manager, Canada", null);
const lisa = person("Lisa Reese", "Compliance officer", "Compliance");
const mike = person("Mike Morris", "General counsel", "Legal");
const dana = person("Dana Price", "HR director", "Human Resources");
person("Joe Smith", "Operations", "Operations");

const dept = (name: string) => activeDepartments(db).find((d) => d.name === name)!.department_id;
const add = (d: string, p: { person_id: string }, lob = "all") => addMember(db, { department_id: dept(d), person_id: p.person_id, lob, actor_id: "nikki.parker" });
add("Finance", sandy);
add("Finance", ernest);
add("Finance", angela, "TSI_CANADA");
add("Compliance and legal", lisa);
add("Compliance and legal", mike);
add("HR", dana);
add("HR", sandy);
createDepartment(db, { name: "Procurement", actor_id: "nikki.parker" });
add("Procurement", ernest);

const admin = firstSuperAdmin(db, { name: "Nikki Parker", email: "nikki@tsi.example", password: "a long enough password 2026" });
const sarah = person("Sarah Sanchez Anderson", "Proposal writer", "Proposals", "sarah@tsi.example");
const made = invite(db, { person_id: sarah.person_id, role: "writer", actor_id: "nikki.parker", email: "sarah@tsi.example" });
const writer = acceptInvite(db, { token: made.token!, password: "a long enough password 2026" });
// A viewer, to show the department page with no acts.
const michael = person("Michael Orefice", "Chief revenue officer", null, "michael@tsi.example");
const asViewer = invite(db, { person_id: michael.person_id, role: "viewer", actor_id: "nikki.parker", email: "michael@tsi.example" });
const viewer = acceptInvite(db, { token: asViewer.token!, password: "a long enough password 2026" });
// D-409: items with departments on SGI 26-26: one late with Finance sent by Sarah (her Today shows Remind Finance), one
// due later with Finance, and one with Compliance and legal sent by Nikki.
const sarahActor = db.select().from(accounts).where(eq(accounts.person_id, sarah.person_id)).get()!.actor_id;
const sgi = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("Saskatchewan"))!.rfp_id;
// The fixture's deadline has passed; two weeks out keeps SGI live, so its items show.
db.update(rfp_opportunities).set({ submission_deadline: new Date(Date.now() + 14 * 86_400_000).toISOString() }).where(eq(rfp_opportunities.rfp_id, sgi)).run();
const gate = (label: string) => db.select().from(requirements).where(and(eq(requirements.rfp_id, sgi), eq(requirements.source_label, label))).get()!.requirement_id;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
sendToDepartment(db, { rfp_id: sgi, requirement_ids: [gate("3.09")], department_id: dept("Finance"), actor_id: sarahActor, due: day(0), now: new Date(Date.now() - 3 * 86_400_000) }, settleRfp);
db.update(department_asks).set({ due_at: new Date(Date.now() - 86_400_000).toISOString() }).where(eq(department_asks.requirement_id, gate("3.09"))).run();
sendToDepartment(db, { rfp_id: sgi, requirement_ids: [gate("3.1")], department_id: dept("Finance"), actor_id: sarahActor, due: day(4) }, settleRfp);
sendToDepartment(db, { rfp_id: sgi, requirement_ids: [gate("1.02"), gate("3.08")], department_id: dept("Compliance and legal"), actor_id: "nikki.parker", due: day(3) }, settleRfp);
fs.writeFileSync(out, JSON.stringify({ admin: admin.session, writer: writer.session, viewer: viewer.session }, null, 2));
console.log(`Seeded ${target}; sessions in ${out}.`);
