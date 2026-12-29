import { asc, eq } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { filesToRead, requirementFiles } from "@/lib/extract/sources";
import { replacedIds } from "@/lib/ingest/replaces";

/**
 * D-450, the bid replay. Turns a bid people already worked into an extraction eval case
 * (`evals/extraction/<slug>/`): the buyer's files requirements are read from, plus its addenda, and labels taken
 * from the list people confirmed. Read only.
 *
 * Only the buyer's files leave: never TSI's answers, filled forms, price sheets or drafts. A label holds only
 * what the existing cases hold (id, label, kind, text, mandatory, form, optional): no owners, experts, verdicts,
 * notes or answers.
 */

/** Longest label text kept; the eval matches on 60% of a label's words, so the start of a long row is enough. */
export const LABEL_CHARS = 300;

export interface CaseLabel {
  id: string;
  label: string | null;
  kind?: "question" | "instruction" | "heading";
  text: string;
  mandatory?: true;
  form?: true;
  optional?: true;
}

export interface CaseFile {
  /** The name the buyer gave the file, as it came. */
  name: string;
  /** Where the file is stored, to copy from. */
  path: string;
  role: "solicitation" | "addendum";
}

export interface EvalCase {
  labels: { name: string; source: string; files: Record<string, CaseFile["role"]>; requirements: CaseLabel[] };
  files: CaseFile[];
}

const FORM_TYPES = new Set(["form", "file_upload", "attachment"]);
const isPricing = (type: string) => /pric/i.test(type);

export function evalCase(db: Db, rfp_id: string, today: string): EvalCase | null {
  const rfp = db.select({ name: rfp_opportunities.rfp_name, issuer: rfp_opportunities.issuer_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;

  const items = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const read = new Set(filesToRead(requirementFiles(db, rfp_id)));
  const replaced = replacedIds(items);
  const files: CaseFile[] = items
    .filter((i) => !replaced.has(i.package_item_id) && i.version_status !== "reference" && !isPricing(i.document_type))
    .flatMap((i): CaseFile[] => {
      const addendum = i.source_type === "addendum" || i.version_status === "addendum";
      if (!read.has(i.package_item_id) && !addendum) return [];
      return [{ name: path.basename(i.original_filename ?? i.normalized_display_name), path: i.storage_reference, role: addendum ? "addendum" : "solicitation" }];
    });
  // Two files with one name (an addendum issued twice) would overwrite each other: the later one gets its place in the list.
  const names = new Set<string>();
  files.forEach((f, n) => {
    if (names.has(f.name)) {
      const ext = path.extname(f.name);
      f.name = `${f.name.slice(0, f.name.length - ext.length)} (${n + 1})${ext}`;
    }
    names.add(f.name);
  });

  const rows = db
    .select({
      label: requirements.source_label,
      ordinal: requirements.ordinal,
      kind: requirements.kind,
      text: requirements.requirement_text,
      mandatory: requirements.mandatory_level,
      type: requirements.response_type,
      status: requirements.status,
    })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r) => r.status !== REMOVED_STATUS);
  const used = new Set<string>();
  const labels = rows.map((r, n): CaseLabel => {
    let id = r.label?.trim() || `row-${n + 1}`;
    if (used.has(id)) id = `${id}#${n + 1}`;
    used.add(id);
    const kind = r.kind === "question" || r.kind === "instruction" || r.kind === "heading" ? r.kind : undefined;
    return {
      id,
      label: r.label?.trim() || null,
      ...(kind ? { kind } : {}),
      text: r.text.length > LABEL_CHARS ? r.text.slice(0, LABEL_CHARS) : r.text,
      ...(r.mandatory === "mandatory" ? { mandatory: true as const } : {}),
      ...(FORM_TYPES.has(r.type) ? { form: true as const } : {}),
      ...(kind ? {} : { optional: true as const }),
    };
  });

  return {
    labels: {
      name: rfp.issuer ? `${rfp.issuer}: ${rfp.name}` : rfp.name,
      source: `A past bid worked in Signet. Labels are the list people confirmed, as it stood on ${today} (D-450 bid replay), not a fresh labelling. Lead-in and boilerplate rows are optional.`,
      files: Object.fromEntries(files.map((f) => [f.name, f.role])),
      requirements: labels,
    },
    files,
  };
}
