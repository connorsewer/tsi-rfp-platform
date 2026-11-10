/**
 * D-412 shots only (not part of the app). Run on the browser checks' database after their seed (tests/e2e/seed.ts),
 * so FAU's Forms and exhibits shows a form in every state: a copy back, one late, one with an expert, one linked
 * and not sent, one not linked, and one in the bid. The forms sit in FAU's own PDF, so the RFP viewer marks their pages.
 * Nothing calls a model. It prints the expert link for the form that is with Kelsey.
 *
 *   DATABASE_PATH=<e2e db> npx tsx scripts/seed-forms-shots.ts
 */
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { expert_file_reads, people, required_artifacts, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { placeChoices, placeForm, personName } from "@/lib/forms/form-place";
import { sendForm } from "@/lib/forms/form-send";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("FAU College of Medicine"))!;
const ACTOR = "joana.ramos";

const person = (name: string, department: string) => db.insert(people).values({ name, department, email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get();
const kelsey = person("Kelsey Lund", "Contracts");
const sam = person("Sam Ortiz", "Finance");
const omar = person("Omar Haddad", "Risk");

const form = (name: string) => db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name, kind: "form", timing: "with_bid" }).returning().get();
const price = form("Attachment B - Price Proposal Form");
const insurance = form("Certificate of Insurance");
const vendor = form("Vendor Information Form");
form("Drug-Free Workplace Certification");
const conflict = form("Conflict of Interest Disclosure");
const w9 = form("W-9");
db.update(required_artifacts).set({ provided: true, provided_by: ACTOR, provided_at: "2026-11-06T15:00:00.000Z" }).where(eq(required_artifacts.required_artifact_id, w9.required_artifact_id)).run();

// Each linked to its own pages of FAU's PDF, as the file it is in (no heading), so each page marks one form.
const names = personName(db);
function link(id: string, from_page: number, to_page: number) {
  const c = placeChoices(db, rfp.rfp_id, id).find((x) => x.requirement_id === null);
  if (!c) throw new Error("FAU has no PDF to link to. Run tests/e2e/seed.ts first.");
  const r = placeForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: id, requirement_id: null, package_item_id: c.package_item_id, from_page, to_page, actor_id: ACTOR }, names);
  if (!r.ok) throw new Error(r.message);
}
link(price.required_artifact_id, 12, 13);
link(insurance.required_artifact_id, 11, 11);
link(vendor.required_artifact_id, 14, 14);
link(conflict.required_artifact_id, 10, 10);

function send(id: string, person_id: string, at: string, due: string) {
  const r = sendForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: id, person_id, actor_id: ACTOR, due, now: new Date(at) });
  if (!r.ok) throw new Error(r.message);
  return r.result;
}
// With Kelsey, due in a few days; late with Omar; and Sam's copy of the price form back.
const kelseys = send(vendor.required_artifact_id, kelsey.person_id, "2026-11-09T15:00:00.000Z", "2026-11-14");
send(insurance.required_artifact_id, omar.person_id, "2026-11-02T15:00:00.000Z", "2026-11-05");
const sams = send(price.required_artifact_id, sam.person_id, "2026-11-03T15:00:00.000Z", "2026-11-12");
const q = db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, sams.expert_document_id)).get()!;
db.insert(expert_file_reads)
  .values({ rfp_id: rfp.rfp_id, sme_person_id: sam.person_id, file_name: "Attachment B - Price Proposal Form (signed).pdf", file_path: "shots-unused", checksum: "shots", mime_type: "application/pdf", uploaded_via: "expert_link", uploaded_by: sam.person_id, uploaded_at: "2026-11-09T18:00:00.000Z", status: "kept", results: [{ sme_question_id: q.sme_question_id, answered: true, answer: "Sent back the completed form.", quotes: [] }], sent_at: "2026-11-09T18:01:00.000Z" })
  .run();

console.log(`FAU forms seeded: 6 forms. Kelsey's link: ${kelseys.path}`);
