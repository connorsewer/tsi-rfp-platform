import { formatDeadlineTime } from "@/lib/rfp/dates";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { triageAttested } from "@/lib/ingest/stage-checks";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { Act } from "@/lib/today/acts";
import { buyerQaCounts } from "./buyer-questions";
import { fieldLabel } from "@/lib/today/fields";
import { REMOVED_STATUS } from "@/lib/extract/edit";
import { requirementCount } from "@/lib/extract/outline";
import { crmFacts, crmLine, type CrmFact } from "./crm-tracked";

/** Where the full views of The RFP live, under /rfps/[id]/. */
const RFP_PATHS = /\/(package|extraction|requirements|qa)(?:[?#]|$)/;

/** The fields worth a glance, in reading order. Anything else stays on Fields. */
const KEY_FIELDS = ["issuer_name", "solicitation_number", "submission_method", "questions_deadline", "pre_bid_datetime", "contract_term", "estimated_value", "page_limit", "required_certifications"];

const SETTLED = new Set(["found", "human_confirmed"]);

export interface RfpBrief {
  /** Acts on this RFP that live on Files, Fields or Requirements: what needs a person. */
  confirm: { title: string; detail: string; href: string }[];
  /** `confirmedBy`: who confirmed the value, for the named decision chip (DESIGN.md Color). */
  fields: { label: string; value: string; confirmed: boolean; confirmedBy: string | null }[];
  fieldsOpen: number;
  files: { name: string; type: string }[];
  attested: boolean;
  requirements: { total: number; questions: number; instructions: number; mandatory: number };
  /** D-102: questions to the buyer, by where they stand, and the questions deadline. */
  qa: { drafts: number; sent: number; answered: number; questions_deadline: string | null };
  /** D-138: what the CRM record adds (contact, pricing model, the deal and how it closed). */
  crm: CrmFact[];
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * The package, its fields and its requirements as one thing a
 * person opens from any stage. The AI reads them unasked, so the brief leads with what needs a
 * person and keeps the rest to a glance; the full views stay one click away.
 */
export function rfpBrief(db: Db, rfp_id: string, acts: Act[]): RfpBrief {
  const rfp = db.select({ questions_deadline: rfp_opportunities.questions_deadline, zone: rfp_opportunities.submission_timezone }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).all();
  const byName = new Map(rows.map((r) => [r.field_name, r] as const));
  const fields = KEY_FIELDS.flatMap((name) => {
    const f = byName.get(name);
    const raw = f && SETTLED.has(f.status) ? (f.human_value ?? f.normalized_value ?? f.extracted_value) : null;
    // A date reads as a date on the RFP's clock, not as the instant it's stored as (D-259).
    const value = raw && DATE_TIME.test(raw) ? formatDeadlineTime(raw, rfp?.zone ?? null, raw) : raw;
    return value ? [{ label: fieldLabel(name), value, confirmed: f!.status === "human_confirmed", confirmedBy: f!.status === "human_confirmed" ? f!.confirmed_by : null }] : [];
  });
  const files = db
    .select({ name: package_items.normalized_display_name, file: package_items.original_filename, type: package_items.document_type })
    .from(package_items)
    .where(eq(package_items.rfp_id, rfp_id))
    .orderBy(asc(package_items.original_filename))
    .all()
    .map((f) => ({ name: f.file ?? f.name, type: f.type }));
  const count = (where: ReturnType<typeof and>) => Number(db.select({ n: sql<number>`count(*)` }).from(requirements).where(where).get()?.n ?? 0);
  return {
    confirm: acts
      .filter((a) => a.rfpId === rfp_id && a.group !== "waiting" && RFP_PATHS.test(a.href))
      .map((a) => ({ title: a.title, detail: a.objectLabel.split(" · ").slice(1).join(" · "), href: a.href })),
    fields,
    fieldsOpen: rows.filter((r) => !SETTLED.has(r.status) && r.status !== "not_applicable").length,
    files,
    attested: triageAttested(db, rfp_id),
    requirements: {
      total: requirementCount(db, rfp_id),
      questions: count(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), ne(requirements.status, REMOVED_STATUS))),
      instructions: count(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "instruction"), ne(requirements.status, REMOVED_STATUS))),
      mandatory: count(and(eq(requirements.rfp_id, rfp_id), eq(requirements.mandatory_level, "mandatory"), ne(requirements.status, REMOVED_STATUS))),
    },
    qa: { ...buyerQaCounts(db, rfp_id), questions_deadline: rfp?.questions_deadline ?? null },
    crm: crmWithRecord(db, rfp_id),
  };
}

/** The record's own number and status lead the CRM section, since the header does not carry them. */
function crmWithRecord(db: Db, rfp_id: string): CrmFact[] {
  const line = crmLine(db, rfp_id);
  if (!line) return [];
  const record = [line.crm_number, line.disposition ?? line.status].filter(Boolean).join(" · ");
  return [...(record ? [{ label: "Record", value: record }] : []), ...crmFacts(db, rfp_id)];
}
