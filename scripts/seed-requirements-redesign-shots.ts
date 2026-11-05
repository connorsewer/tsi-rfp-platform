/**
 * D-376 shots only (not part of the app). Run on the browser checks' database after their seed, so FAU's Requirements
 * looks like a real package (State of Minnesota): four files, one not read whole (the lead with Read the RFP again),
 * one confirmed, one waiting; rows removed by people; gates; and a library check on file. Nothing calls a model.
 *
 *   DATABASE_PATH=<e2e db> npx tsx scripts/seed-requirements-redesign-shots.ts          # the package
 *   DATABASE_PATH=<e2e db> npx tsx scripts/seed-requirements-redesign-shots.ts read     # the addendum read whole
 */
import { and, desc, eq, ne } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { content_items, document_passages, package_items, requirement_gates, requirement_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { removeRequirement } from "@/lib/extract/edit";
import { confirmList } from "@/lib/extract/list-confirm";
import { REMOVED_STATUS } from "@/lib/extract/outline";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("FAU College of Medicine"))!;
const ADDENDUM = "Addendum 1 - Questions and Answers.pdf";

if (process.argv[2] === "read") {
  const item = db.select().from(package_items).where(and(eq(package_items.rfp_id, rfp.rfp_id), eq(package_items.original_filename, ADDENDUM))).get()!;
  const last = db.select().from(requirement_reads).where(eq(requirement_reads.package_item_id, item.package_item_id)).orderBy(desc(requirement_reads.read_at)).get()!;
  db.insert(requirement_reads)
    .values({ rfp_id: rfp.rfp_id, package_item_id: item.package_item_id, correlation_id: "shots-read", passage_count: last.passage_count, accounted: last.passage_count, furniture_ids: last.furniture_ids, disagreements: 2, complete: true, read_at: new Date(Date.now() + 1000).toISOString() })
    .run();
  console.log("Addendum read whole.");
  process.exit(0);
}

const fau = db.select().from(package_items).where(eq(package_items.rfp_id, rfp.rfp_id)).all().find((p) => p.original_filename?.startsWith("FAU 2027-ITN"))!;
const model = db.select().from(document_passages).where(and(eq(document_passages.package_item_id, fau.package_item_id), ne(document_passages.shape, "furniture"))).orderBy(document_passages.ordinal).get()!;
let ordinal = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().reduce((m, r) => Math.max(m, r.ordinal + 1), 0);

type Row = { kind: "question" | "instruction"; label: string; text: string; second?: "question" | "instruction" | "boilerplate" };
/** One file: its passages (one a row), extra passages left off the list, and its read. */
function file(name: string, rows: Row[], extra: { unread?: string[]; furniture?: string[]; complete: boolean }) {
  const package_item_id = crypto.randomUUID();
  db.insert(package_items)
    .values({ package_item_id, rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/pdf", captured_by: "nikki.parker", storage_reference: fau.storage_reference, document_type: "attachment", size_bytes: fau.size_bytes })
    .run();
  let n = 0;
  const passage = (text: string) => {
    const passage_id = crypto.randomUUID();
    db.insert(document_passages)
      .values({ passage_id, package_item_id, rfp_id: rfp.rfp_id, ordinal: n, shape: "paragraph", text, page: 1 + Math.floor(n / 6), locator: `page ${1 + Math.floor(n++ / 6)}`, anchor: model.anchor, style: model.style, char_count: text.length })
      .run();
    return passage_id;
  };
  for (const r of rows) {
    const id = passage(`${r.label} ${r.text}`);
    db.insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: ordinal++, requirement_text: r.text, normalized_requirement: r.text.toLowerCase(), category: "contractual", kind: r.kind, mandatory_level: "mandatory", response_type: "narrative", source_label: r.label, source_reference_ids: [], passage_ids: [id], second_read_kind: r.second ?? null })
      .run();
  }
  const unread = (extra.unread ?? []).map(passage);
  const furniture = (extra.furniture ?? []).map(passage);
  db.insert(requirement_reads)
    .values({ rfp_id: rfp.rfp_id, package_item_id, correlation_id: "shots", passage_count: n, accounted: n - unread.length, unaccounted_ids: unread, furniture_ids: furniture, disagreements: rows.filter((r) => r.second).length, complete: extra.complete })
    .run();
  return package_item_id;
}

file(
  ADDENDUM,
  [
    { kind: "question", label: "Q1", text: "Will the University accept a Respondent's own form of the insurance certificate in place of Exhibit B?", second: "instruction" },
    { kind: "instruction", label: "A1", text: "Respondents shall use the certificate form in Exhibit B. No other form will be accepted.", second: "boilerplate" },
    { kind: "question", label: "Q2", text: "Describe how the Respondent will staff the medical interpreting service on nights and weekends." },
    { kind: "question", label: "Q3", text: "Provide three references from academic medical centers served in the last five years." },
  ],
  {
    complete: false,
    unread: ["Q4 Is a Florida business license required at the time of the response, or only at award?", "A4 Only at award. The awarded Respondent shall provide it within ten business days.", "The due date for responses is not changed by this addendum."],
  },
);
const priceForm = file(
  "Attachment B - Price Proposal Form.pdf",
  [
    { kind: "question", label: "1", text: "State the hourly rate for on-site interpreting, by language group." },
    { kind: "question", label: "2", text: "State the per-minute rate for video remote interpreting." },
    { kind: "question", label: "3", text: "State the rate for document translation, per word." },
    { kind: "instruction", label: "4", text: "Rates shall be firm for the initial term of the contract." },
  ],
  { complete: true, furniture: ["Attachment B, page 1 of 2", "FAU ITN 2027-0008"] },
);
file(
  "Attachment C - Insurance Requirements.pdf",
  [
    { kind: "instruction", label: "C.1", text: "The Contractor shall maintain commercial general liability insurance of at least $1,000,000 per occurrence." },
    { kind: "instruction", label: "C.2", text: "The Contractor shall maintain professional liability insurance of at least $2,000,000 in the aggregate." },
    { kind: "instruction", label: "C.3", text: "The University shall be named as an additional insured on the general liability policy." },
  ],
  { complete: true, furniture: ["Page 1 of 1"] },
);
const confirmed = confirmList(db, { rfp_id: rfp.rfp_id, package_item_id: priceForm, actor_id: "joana.ramos" });
if (!confirmed.ok) throw new Error(confirmed.message);

// Gates on the insurance rows and three of the ITN's instructions.
const live = db
  .select()
  .from(requirements)
  .where(and(eq(requirements.rfp_id, rfp.rfp_id), ne(requirements.status, REMOVED_STATUS)))
  .orderBy(requirements.ordinal)
  .all();
const gated = [...live.filter((r) => r.source_label?.startsWith("C.")), ...live.filter((r) => r.kind === "instruction" && !r.source_label?.startsWith("C.")).slice(4, 7)];
gated.forEach((r, i) =>
  db
    .insert(requirement_gates)
    .values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, gate_category: i < 3 ? "insurance" : "licensing", system_classification: i % 3 === 2 ? "conditional_candidate" : "pass_candidate", system_rationale: "shots", confidence: 0.8 })
    .run(),
);

// Three questions people removed.
const questions = live.filter((r) => r.kind === "question" && !gated.includes(r));
for (const [r, by] of [
  [questions[3], "joana.ramos"],
  [questions[11], "neil.harris"],
  [questions[20], "joana.ramos"],
] as const) {
  const out = removeRequirement(db, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, actor_id: by });
  if (!out.ok) throw new Error(out.message);
}

// A library check on file over the questions still listed, at every level, the addendum's last three never checked.
const items = db.select({ id: content_items.content_item_id }).from(content_items).limit(20).all();
const LEVELS = ["approved", "approved", "unreviewed_only", "partial", "none"] as const;
const checked = live.filter((r) => r.kind === "question").filter((r) => !["Q2", "Q3"].includes(r.source_label ?? ""));
const rows = checked.map((r, i) => ({ r: r.requirement_id, l: LEVELS[i % LEVELS.length], c: LEVELS[i % LEVELS.length] === "none" ? null : items[i % items.length].id, s: 0.7 }));
recordEvent(db, {
  correlation_id: "shots",
  rfp_id: rfp.rfp_id,
  event_type: "library.coverage_read",
  actor_type: "system",
  actor_id: "library.coverage",
  related_object_type: "rfp_opportunity",
  related_object_id: rfp.rfp_id,
  metadata: { counts: Object.fromEntries(["approved", "unreviewed_only", "partial", "none"].map((l) => [l, rows.filter((x) => x.l === l).length])), unread: 0, rows },
});
console.log(`FAU shots: 4 files, ${gated.length} gates, 3 removed, ${rows.length} questions checked.`);
