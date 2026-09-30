import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { required_artifacts } from "@/lib/domain/schema";
import { citer, type CitationRef } from "./requirements-view";
import { onlyWhen, type RequiredFormTiming } from "./listed-forms";

/**
 * D-150. The Plan page's "Required forms", grouped by when each is due: with the bid, on award,
 * only if (with the case), and not sorted yet. What was read as a requirement rather than a
 * form is counted apart, and a row merged into another never shows.
 */

export interface FormLine {
  id: string;
  name: string;
  provided: boolean;
  /** "only if bidding an alternate brand", for the Only if group. */
  condition: string | null;
  /** Where it came from: the file and page. */
  citations: CitationRef[];
}

export type FormGroupKey = RequiredFormTiming | "unsorted";

export interface FormGroup {
  key: FormGroupKey;
  title: string;
  forms: FormLine[];
}

export interface RequiredFormsView {
  /** Non-empty groups in reading order: with the bid, on award, only if, not sorted yet. */
  groups: FormGroup[];
  /** Read as requirements, not forms: shown apart, never counted. */
  requirements: FormLine[];
  /** Forms that count, across every group. */
  count: number;
  unsorted: number;
}

const TITLES: Record<FormGroupKey, string> = { with_bid: "With the bid", on_award: "On award", only_if: "Only if…", unsorted: "Not sorted yet" };
const ORDER: FormGroupKey[] = ["with_bid", "on_award", "only_if", "unsorted"];

export function requiredFormsView(db: Db, rfp_id: string): RequiredFormsView {
  const rows = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all().filter((a) => !a.merged_into);
  const cite = citer(db, rows.flatMap((a) => a.source_reference_ids));
  const line = (a: (typeof rows)[number]): FormLine => ({
    id: a.required_artifact_id,
    name: a.name,
    provided: a.provided,
    condition: a.timing === "only_if" ? onlyWhen(a.condition) : null,
    citations: cite(a.source_reference_ids),
  });
  const requirements = rows.filter((a) => a.kind === "requirement").map(line);
  const forms = rows.filter((a) => a.kind !== "requirement");
  const groups = ORDER.map((key) => ({ key, title: TITLES[key], forms: forms.filter((a) => (a.timing ?? "unsorted") === key).map(line) })).filter((g) => g.forms.length);
  return { groups, requirements, count: forms.length, unsorted: forms.filter((a) => a.timing === null).length };
}
