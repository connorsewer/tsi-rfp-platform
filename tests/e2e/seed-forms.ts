/**
 * D-412. FAU's Forms and exhibits as a work list, for the browser checks and the design shots: a form in every
 * state, linked to pages of FAU's own PDF (seed-passages.ts puts it there), so the RFP viewer marks them. A copy
 * back from Sam, one late with Omar, one with Kelsey, one linked and not sent, one not linked, and a W-9 in the
 * bid. Dates are counted from today, so the states hold whenever the run is. Kelsey's link is left where the
 * specs read it (E2E_FORM_LINK_FILE). Nothing calls a model.
 *
 * Shots: scripts/fixture-server.sh with FIXTURE_SEED_EXTRA=tests/e2e/seed.ts, then FAU's Requirements › Forms and exhibits.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { expert_file_reads, people, required_artifacts, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { placeChoices, placeForm, personName } from "@/lib/forms/form-place";
import { sendForm } from "@/lib/forms/form-send";
import { passagesSeeded } from "./seed-passages";

function seedForms() {
  const db = openDb(process.env.DATABASE_PATH!);
  const found = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("FAU College of Medicine"));
  if (!found) throw new Error("The fixture has no FAU RFP: has seed-worst-case.ts changed?");
  const rfp = found;
  // D-447: the fixture acts as Nikki, who is on People, so these acts are stored as a person's.
  const ACTOR = "nikki.parker";
  const DAY = 86_400_000;
  const at = (days: number) => new Date(Date.now() + days * DAY);
  const dayOf = (days: number) => at(days).toISOString().slice(0, 10);

  const person = (name: string, department: string) => db.insert(people).values({ name, department, email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get();
  const kelsey = person("Kelsey Lund", "Contracts");
  // Two people the fixture already has, so People keeps under eight rows (tests/e2e/norm.ts reads eight as a table).
  const [sam, omar] = db.select().from(people).all().filter((p) => p.person_id !== kelsey.person_id && p.email);
  if (!sam || !omar) throw new Error("The fixture needs two people with an email for the forms seed.");

  const form = (name: string) => db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name, kind: "form", timing: "with_bid" }).returning().get();
  const price = form("Attachment B - Price Proposal Form");
  const insurance = form("Certificate of Insurance");
  const vendor = form("Vendor Information Form");
  form("Drug-Free Workplace Certification");
  const conflict = form("Conflict of Interest Disclosure");
  const w9 = form("W-9");
  db.update(required_artifacts).set({ provided: true, provided_by: ACTOR, provided_at: at(-4).toISOString() }).where(eq(required_artifacts.required_artifact_id, w9.required_artifact_id)).run();

  // Each on its own pages of FAU's PDF, as the file it is in (no heading), so each page marks one form.
  const names = personName(db);
  function link(id: string, from_page: number, to_page: number) {
    const c = placeChoices(db, rfp.rfp_id, id).find((x) => x.requirement_id === null);
    if (!c) throw new Error("FAU has no PDF to link to: seed-passages.ts runs first.");
    const r = placeForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: id, requirement_id: null, package_item_id: c.package_item_id, from_page, to_page, actor_id: ACTOR }, names);
    if (!r.ok) throw new Error(r.message);
  }
  link(price.required_artifact_id, 12, 13);
  link(insurance.required_artifact_id, 11, 11);
  link(vendor.required_artifact_id, 14, 14);
  link(conflict.required_artifact_id, 10, 10);

  function send(id: string, person_id: string, sent: number, due: number) {
    const r = sendForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: id, person_id, actor_id: ACTOR, due: dayOf(due), now: at(sent) });
    if (!r.ok) throw new Error(r.message);
    return r.result;
  }
  const kelseys = send(vendor.required_artifact_id, kelsey.person_id, -1, 4);
  send(insurance.required_artifact_id, omar.person_id, -8, -5);
  const sams = send(price.required_artifact_id, sam.person_id, -7, 2);
  const q = db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, sams.expert_document_id)).get()!;
  db.insert(expert_file_reads)
    .values({ rfp_id: rfp.rfp_id, sme_person_id: sam.person_id, file_name: "Attachment B - Price Proposal Form (signed).pdf", file_path: "e2e-unused", checksum: "e2e", mime_type: "application/pdf", uploaded_via: "expert_link", uploaded_by: sam.person_id, uploaded_at: at(-1).toISOString(), status: "kept", results: [{ sme_question_id: q.sme_question_id, answered: true, answer: "Sent back the completed form.", quotes: [] }], sent_at: at(-1).toISOString() })
    .run();

  if (process.env.E2E_FORM_LINK_FILE && kelseys.path) fs.writeFileSync(process.env.E2E_FORM_LINK_FILE, kelseys.path);
  console.log(`FAU forms seeded: 6 forms. Kelsey's link: ${kelseys.path}`);
}

// Not awaited at the top: the seed runs as CommonJS (seed-passages.ts). A failure fails the seed.
void passagesSeeded.then(seedForms).catch((e) => {
  console.error(e);
  process.exit(1);
});
