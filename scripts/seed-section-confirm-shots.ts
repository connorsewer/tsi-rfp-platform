/**
 * D-353 shots only (not part of the app): after the UI fixture, three sections at the end of Saskatchewan's
 * requirements, as in Joana's State of Minnesota RFP: one not sent yet (for the Send dialog), one sent to an
 * expert as "Only confirm" and waiting, and one sent and passed. Nothing calls a model.
 */
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, requirement_gates, requirements, sme_questions } from "@/lib/domain/schema";
import { inDocumentOrder } from "@/lib/extract/outline";
import { sendDocument } from "@/lib/review/expert-document";
import { recordVerdict } from "@/lib/review/gate-verdicts";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const db = openDb(process.env.DATABASE_PATH!);
let ordinal = inDocumentOrder(db, SGI).reduce((m, r) => Math.max(m, r.ordinal + 1), 0);
const row = (kind: "heading" | "instruction", label: string | null, text: string) =>
  db
    .insert(requirements)
    .values({ rfp_id: SGI, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "contractual", source_label: label, kind, mandatory_level: kind === "heading" ? "informational" : "mandatory", heading_level: kind === "heading" ? 1 : null, status: "confirmed" })
    .returning()
    .get();
const notAGate = (requirement_id: string) =>
  db.insert(requirement_gates).values({ rfp_id: SGI, requirement_id, gate_category: "privacy", system_classification: "pass_candidate", system_rationale: "shots", confidence: 0.5, final_disposition: "not_a_gate", decided_by: "joana.ramos", decided_at: "2026-10-30T15:00:00Z" }).run();

const x = row("heading", null, "ATTACHMENT X – DATA SHARING AND BUSINESS ASSOCIATE AGREEMENT TERMS AND CONDITIONS");
notAGate(row("instruction", "D.1", "Privacy and Security Safeguards. CONTRACTOR shall develop, maintain, and enforce policies, procedures, and safeguards to protect Protected Information.").requirement_id);
row("instruction", "E.2", "Investigation. Upon discovery of any actual or suspected Privacy Incident, Security Incident, or Breach, CONTRACTOR will investigate it promptly.");
row("instruction", "F.2.b", "Final report. CONTRACTOR will, upon completion of its investigation of a Privacy Incident, submit a final report to STATE.");
const y = row("heading", null, "EXHIBIT B: INSURANCE REQUIREMENTS");
row("instruction", "3.1", "Network Security and Privacy Liability Insurance. CONTRACTOR shall maintain this coverage for the term of the Contract.");
row("instruction", "3.2", "CONTRACTOR shall furnish a certificate of insurance before work begins.");
const z = row("heading", null, "EXHIBIT A: CONTRACT TERMS");
row("instruction", "5", "Indemnification. CONTRACTOR must indemnify, save, and hold STATE harmless from all claims.");
row("instruction", "6", "Governing Law. Minnesota law governs this Contract.");

const list = db.select().from(people).all();
const expert = list.find((p) => p.department) ?? list[0];
for (const h of [y, z]) {
  const sent = sendDocument(db, { rfp_id: SGI, target: { heading_requirement_id: h.requirement_id }, person_id: expert.person_id, actor_id: "joana.ramos", ask_kind: "confirm_only" });
  if (!sent.ok) throw new Error(sent.message);
}
const zGate = inDocumentOrder(db, SGI).find((r) => r.requirement_text.startsWith('Accept "EXHIBIT A'))!;
const question = db.select().from(sme_questions).where(eq(sme_questions.requirement_id, zGate.requirement_id)).get()!;
recordVerdict(db, { question, verdict: "meets", person_id: expert.person_id, now: new Date("2026-11-02T15:00:00Z") });
console.log(`Sections seeded on SGI: Attachment X ${x.requirement_id} (not sent), Exhibit B waiting, Exhibit A passed by ${expert.name}.`);
