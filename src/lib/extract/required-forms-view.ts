import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { required_artifacts } from "@/lib/domain/schema";
import { citer, type CitationRef } from "./requirements-view";
import { onlyWhen, type RequiredFormTiming } from "./listed-forms";
import { staleForms } from "./required-forms";
import { exhibitPlaces, type ExhibitPlaceView } from "@/lib/exhibits/exhibit-place";
import { appendixLines } from "@/lib/exhibits/separate-files";

/**
 * D-150. The Plan page's "Required forms", grouped by when each is due: with the bid, on award,
 * only if (with the case), and not sorted yet. What was read as a requirement rather than a
 * form is counted apart, and a row merged into another never shows.
 *
 * D-167. Two lists, each grouped as above: Forms (parts of the RFP to complete) and Exhibits
 * (documents of TSI's own sent to meet a requirement). Rows not sorted yet sit after both.
 */

export interface FormLine {
  id: string;
  name: string;
  provided: boolean;
  /** "only if bidding an alternate brand", for the Only if group. */
  condition: string | null;
  citations: CitationRef[];
  /** D-210: what the edit form starts from: when it is due and the case as stored. */
  timing: RequiredFormTiming | null;
  case_words: string | null;
  /** Rows the sort folded into this one as repeats, each one a person can separate. */
  merged: Array<{ id: string; name: string }>;
  /** D-250, D-419: an exhibit's place, a separate file or inside the Word file; null on a form or a row not sorted yet. */
  place: ExhibitPlaceView | null;
  /** D-419: the name its file goes to the buyer under ("Appendix A - Work plan.pdf"), when it has one. */
  file_name: string | null;
  /** D-419: the RFP exhibit chosen as its file, when one is. */
  file_exhibit_id: string | null;
}

export type FormGroupKey = RequiredFormTiming | "unsorted";
export type FormListKey = "form" | "document";

export interface FormGroup {
  key: FormGroupKey;
  title: string;
  forms: FormLine[];
}

export interface FormList {
  key: FormListKey;
  title: string;
  /** Non-empty groups in reading order: with the bid, on award, only if. */
  groups: FormGroup[];
  count: number;
}

export interface RequiredFormsView {
  /** Forms, then Exhibits; a list with nothing in it is left out. */
  lists: FormList[];
  /** Not sorted yet: neither a form nor an exhibit until the read. */
  unsortedForms: FormLine[];
  /** Read as requirements, not forms: shown apart, never counted. */
  requirements: FormLine[];
  count: number;
  unsorted: number;
  /** Sorted before D-167: the next "Sort" reads their form-or-exhibit call again. */
  stale: number;
}

const TITLES: Record<FormGroupKey, string> = { with_bid: "With the bid", on_award: "On award", only_if: "Only if…", unsorted: "Not sorted yet" };
const ORDER: RequiredFormTiming[] = ["with_bid", "on_award", "only_if"];
const LISTS: Array<{ key: FormListKey; title: string }> = [
  { key: "form", title: "Forms" },
  { key: "document", title: "Exhibits" },
];

export function requiredFormsView(db: Db, rfp_id: string): RequiredFormsView {
  const all = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  const rows = all.filter((a) => !a.merged_into);
  const folded = Map.groupBy(
    all.filter((a) => a.merged_into),
    (a) => a.merged_into!,
  );
  const cite = citer(db, rows.flatMap((a) => a.source_reference_ids));
  const hasExhibits = rows.some((a) => a.kind === "document");
  const places = hasExhibits ? exhibitPlaces(db, rfp_id) : new Map<string, ExhibitPlaceView>();
  const fileOf = new Map(hasExhibits ? appendixLines(db, rfp_id).flatMap((l) => (l.required_artifact_id && l.file_name ? [[l.required_artifact_id, { name: l.file_name, exhibit_id: l.file?.exhibit_id ?? null }] as const] : [])) : []);
  const line = (a: (typeof rows)[number]): FormLine => ({
    id: a.required_artifact_id,
    name: a.name,
    provided: a.provided,
    condition: a.timing === "only_if" ? onlyWhen(a.condition) : null,
    citations: cite(a.source_reference_ids),
    timing: a.timing,
    case_words: a.condition,
    merged: (folded.get(a.required_artifact_id) ?? []).map((m) => ({ id: m.required_artifact_id, name: m.name })),
    place: a.timing !== null ? (places.get(a.required_artifact_id) ?? null) : null,
    file_name: fileOf.get(a.required_artifact_id)?.name ?? null,
    file_exhibit_id: fileOf.get(a.required_artifact_id)?.exhibit_id ?? null,
  });
  const requirements = rows.filter((a) => a.kind === "requirement").map(line);
  const forms = rows.filter((a) => a.kind !== "requirement");
  const sorted = forms.filter((a) => a.timing !== null);
  const lists = LISTS.map(({ key, title }) => {
    // A sorted row with no kind (never expected) reads as a form, the safer place to look.
    const mine = sorted.filter((a) => (a.kind === "document" ? "document" : "form") === key);
    const groups = ORDER.map((t) => ({ key: t as FormGroupKey, title: TITLES[t], forms: mine.filter((a) => a.timing === t).map(line) })).filter((g) => g.forms.length);
    return { key, title, groups, count: mine.length };
  }).filter((l) => l.count);
  const unsortedForms = forms.filter((a) => a.timing === null).map(line);
  return { lists, unsortedForms, requirements, count: forms.length, unsorted: unsortedForms.length, stale: staleForms(db, rfp_id).length };
}
