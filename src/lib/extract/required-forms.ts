import { and, eq, inArray } from "drizzle-orm";
import type { AiGateway, UntrustedText } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { requiredFormsReaderTask } from "@/lib/ai-gateway/tasks/required-forms-reader";
import { emit } from "@/lib/decide/context";
import type { Db } from "@/lib/domain/db";
import { ai_runs, document_chunks, package_items, required_artifacts, source_references } from "@/lib/domain/schema";
import type { RequiredFormKind, RequiredFormTiming } from "./listed-forms";

/**
 * D-150. Nikki's West Virginia list: eleven "required forms", all "Not provided", with the
 * pricing page twice, a performance improvement plan that is a promise rather than a form, and
 * bonds due only on award. Each form is sorted once: what it is (form, document, or a
 * requirement that is no file), when it is due (with the bid, on award, only if), and which
 * earlier one it repeats. Obvious repeats merge by name first, with no model; AI-TASK-033
 * reads the rest with the passages they came from. A merged row keeps its id and its history
 * and never shows or counts again; a row that is provided is never merged into another.
 * A failed read leaves the rows unsorted, and an unsorted row counts as due with the bid.
 *
 * D-167. Nikki: a form is a part of the RFP the bidder completes; anything that asks for a
 * document of the bidder's own is an appendix. Kind "form" is a form and "document" an
 * appendix. A row read before that rule (AI-TASK-033 before 1.1.0) has its form-or-appendix
 * call read again on the next sort, and a person can move one by hand, which a later read
 * never undoes.
 */

type Row = typeof required_artifacts.$inferSelect;
export { isDueWithBid, isListedForm } from "./listed-forms";
export type { RequiredFormKind, RequiredFormTiming };

export const SORT_EVENT = "required_artifact.sorted";
const ACTOR = "extract.sortRequiredForms";

/** Words that say how a form is handed in, not which form it is. */
const FILLER = new Set(
  "completed complete completion filled form forms signed sign signature executed notarized dated original copy copies full fully in and or the of with for to by if being be is are as on all any each its their your please provide provided include included attach attached submit submitted required requested bidder bidders vendor vendors offeror respondent proposer".split(" "),
);

/** The words that name the form, filler dropped: "Completed Exhibit A Pricing Page" -> exhibit a pricing page. Pure. */
export function formWords(name: string): Set<string> {
  const words = name
    .toLowerCase()
    .replace(/[‘’']/g, "")
    .replace(/\b([a-z]+)-(\d)/g, "$1$2") // "W-9" is "W9"
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w));
  return new Set(words);
}

/**
 * The same form by name alone: one name's words are all in the other's, and there are at
 * least two of them, so "Addendum" alone never swallows "Addendum Acknowledgment Form". Pure.
 */
export function sameFormByName(a: string, b: string): boolean {
  const x = formWords(a);
  const y = formWords(b);
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  if (!small.size) return false;
  if (small.size < 2 && small.size !== big.size) return false;
  for (const w of small) if (!big.has(w)) return false;
  return true;
}

export interface Merge {
  keep: string;
  drop: string;
}

type Mergeable = Pick<Row, "required_artifact_id" | "provided" | "merged_into">;

/**
 * Which of two rows for the same form stays: the provided one, else the earlier. Null when
 * both are provided (two files a person attached are never folded into one). Pure.
 */
export function mergeOrder<T extends Mergeable>(earlier: T, later: T): Merge | null {
  if (earlier.provided && later.provided) return null;
  const [keep, drop] = later.provided && !earlier.provided ? [later, earlier] : [earlier, later];
  return { keep: keep.required_artifact_id, drop: drop.required_artifact_id };
}

/**
 * The name pass before the model: each live row that repeats an earlier live one by name,
 * where at least one of the two isn't sorted yet (a sorted pair was already read). Pure.
 */
export function preMerges<T extends Mergeable & Pick<Row, "name" | "timing">>(rows: T[]): Merge[] {
  const live = rows.filter((r) => !r.merged_into);
  const gone = new Set<string>();
  const out: Merge[] = [];
  for (let j = 0; j < live.length; j++) {
    for (let i = 0; i < j; i++) {
      const a = live[i];
      const b = live[j];
      if (gone.has(a.required_artifact_id) || gone.has(b.required_artifact_id)) continue;
      if (a.timing !== null && b.timing !== null) continue;
      if (!sameFormByName(a.name, b.name)) continue;
      const m = mergeOrder(a, b);
      if (!m) continue;
      out.push(m);
      gone.add(m.drop);
      if (m.drop === b.required_artifact_id) break;
    }
  }
  return out;
}

/**
 * Folds one row into another: the dropped row points at the kept one, and the kept one gains
 * its citations (and its sort, when it had none). Refuses a provided row.
 */
function mergeRows(db: Db, m: Merge): boolean {
  const keep = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, m.keep)).get();
  const drop = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, m.drop)).get();
  if (!keep || !drop || drop.provided || keep.merged_into || drop.merged_into || keep.rfp_id !== drop.rfp_id) return false;
  const refs = [...new Set([...keep.source_reference_ids, ...drop.source_reference_ids])];
  const sort = keep.timing === null && drop.timing !== null ? { kind: drop.kind, timing: drop.timing, condition: drop.condition, sorted_ai_run_id: drop.sorted_ai_run_id } : {};
  db.update(required_artifacts).set({ source_reference_ids: refs, ...sort }).where(eq(required_artifacts.required_artifact_id, keep.required_artifact_id)).run();
  db.update(required_artifacts).set({ merged_into: keep.required_artifact_id }).where(eq(required_artifacts.required_artifact_id, drop.required_artifact_id)).run();
  return true;
}

export interface FormSort {
  /** The id as the model saw it ("F3"). */
  id: string;
  kind: RequiredFormKind;
  timing: RequiredFormTiming;
  condition: string | null;
  same_as: string | null;
}

/**
 * Applies one read to the rows it was given (`refs` maps "F1" to a row id). Only rows not
 * sorted yet take a kind and timing; a row in `rekind` (read before D-167) takes only its
 * form-or-appendix call, never "requirement" and never a new timing. A same_as pointing
 * forward, at itself or at nothing is ignored. Returns what changed.
 */
export function applyFormSort(db: Db, refs: Map<string, string>, sorts: FormSort[], ai_run_id: string, rekind: ReadonlySet<string> = new Set()): { sorted: number; moved: number; merged: Merge[] } {
  const order = [...refs.keys()];
  let sorted = 0;
  let moved = 0;
  for (const s of sorts) {
    const id = refs.get(s.id.trim());
    if (!id) continue;
    const row = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get();
    if (!row) continue;
    if (row.timing !== null) {
      if (!rekind.has(id) || (row.kind !== "form" && row.kind !== "document")) continue;
      const kind = s.kind === "form" || s.kind === "document" ? s.kind : row.kind;
      if (kind !== row.kind) moved++;
      // Stamped either way, so the row isn't read again.
      db.update(required_artifacts).set({ kind, sorted_ai_run_id: ai_run_id }).where(eq(required_artifacts.required_artifact_id, id)).run();
      continue;
    }
    const condition = s.timing === "only_if" ? s.condition?.trim().replace(/\.$/, "") || null : null;
    db.update(required_artifacts).set({ kind: s.kind, timing: s.timing, condition, sorted_ai_run_id: ai_run_id }).where(eq(required_artifacts.required_artifact_id, id)).run();
    sorted++;
  }
  const merged: Merge[] = [];
  for (const s of sorts) {
    const laterId = refs.get(s.id.trim());
    const earlierRef = s.same_as?.trim();
    const earlierId = earlierRef ? refs.get(earlierRef) : undefined;
    if (!laterId || !earlierId || laterId === earlierId || order.indexOf(earlierRef!) > order.indexOf(s.id.trim())) continue;
    const get = (id: string) => db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get();
    // "F3 is F2" after F2 went into F1 means F3 is F1.
    let earlier = get(earlierId);
    for (let hops = 0; earlier?.merged_into && hops < 5; hops++) earlier = get(earlier.merged_into);
    const later = get(laterId);
    if (!earlier || !later || earlier.merged_into || later.merged_into || earlier.required_artifact_id === later.required_artifact_id) continue;
    const m = mergeOrder(earlier, later);
    if (m && mergeRows(db, m)) merged.push(m);
  }
  return { sorted, moved, merged };
}

/** The passage each form was cited from, a little wider than the quote, so "upon award" is in view. */
function excerptsFor(db: Db, forms: Array<{ ref: string; row: Row }>): UntrustedText[] {
  const refIds = [...new Set(forms.flatMap((f) => f.row.source_reference_ids))];
  const refs = new Map(
    (refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : []).map((r) => [r.source_reference_id, r] as const),
  );
  const itemIds = [...new Set([...refs.values()].filter((r) => r.source_object_type === "package_item").map((r) => r.source_object_id))];
  const files = new Map(
    itemIds.length ? db.select({ id: package_items.package_item_id, name: package_items.original_filename }).from(package_items).where(inArray(package_items.package_item_id, itemIds)).all().map((f) => [f.id, f.name] as const) : [],
  );
  const chunk = (item: string, locator: string) =>
    db
      .select({ text: document_chunks.text })
      .from(document_chunks)
      .where(and(eq(document_chunks.package_item_id, item), eq(document_chunks.locator_value, locator)))
      .get()?.text ?? null;
  return forms.flatMap(({ ref, row }) => {
    const lines = row.source_reference_ids
      .map((id) => refs.get(id))
      .filter((r) => r !== undefined)
      .slice(0, 3)
      .map((r) => {
        const quote = (r.evidence_text ?? "").trim();
        const page = r.source_object_type === "package_item" ? chunk(r.source_object_id, r.locator_value) : null;
        return `(${[files.get(r.source_object_id), r.locator_value].filter(Boolean).join(", ")}) ${around(page, quote)}`;
      });
    return lines.length ? [{ source_object_type: "required_artifact", source_object_id: ref, text: `[${ref}] ${lines.join("\n")}` }] : [];
  });
}

/** Up to about 900 characters of the page around the quote; the quote alone when the page doesn't hold it. Pure. */
export function around(page: string | null, quote: string): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  if (!page) return flat(quote).slice(0, 900);
  const text = flat(page);
  const at = quote ? text.toLowerCase().indexOf(flat(quote).slice(0, 60).toLowerCase()) : -1;
  if (at < 0) return flat(quote || text).slice(0, 900);
  const start = Math.max(0, at - 300);
  return `${start > 0 ? "…" : ""}${text.slice(start, at + 600)}`;
}

export interface SortResult {
  status: "ok" | "skipped" | "failed";
  /** Rows given a kind and timing by the read. */
  sorted: number;
  /** Rows read before D-167 that moved between forms and appendices. */
  moved: number;
  /** Rows folded into another, by name or by the read. */
  merged: number;
  message: string;
  ai_run_id: string | null;
}

/** Rows still to sort: live and without a timing. */
export function unsortedForms(db: Db, rfp_id: string): Row[] {
  return db
    .select()
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .filter((a) => !a.merged_into && a.timing === null);
}

/** The AI-TASK-033 version that reads a form apart from an appendix (D-167). */
export const KIND_RULE_VERSION = "1.1.0";

/** "1.0.0" is before "1.1.0". Pure. */
export function versionBefore(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0;
  }
  return false;
}

/**
 * Live forms and appendices whose call came from a read before D-167. A row a person moved
 * has no sorted_ai_run_id, so it is never here.
 */
export function staleKindForms(db: Db, rfp_id: string): Row[] {
  const rows = db
    .select()
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .filter((a) => !a.merged_into && a.timing !== null && (a.kind === "form" || a.kind === "document") && a.sorted_ai_run_id);
  const runIds = [...new Set(rows.map((a) => a.sorted_ai_run_id!))];
  if (!runIds.length) return [];
  const version = new Map(db.select({ id: ai_runs.ai_run_id, v: ai_runs.task_version }).from(ai_runs).where(inArray(ai_runs.ai_run_id, runIds)).all().map((r) => [r.id, r.v] as const));
  return rows.filter((a) => {
    const v = version.get(a.sorted_ai_run_id!);
    return v !== undefined && versionBefore(v, KIND_RULE_VERSION);
  });
}

export const MOVE_EVENT = "required_artifact.kind_changed";

/**
 * D-167. A person moves one between Forms and Appendices (or a requirement into either). The
 * row loses its sorted_ai_run_id, so no later read moves it back. A row not sorted yet takes
 * "with the bid", the same as it counts until it is.
 */
export function setFormKind(db: Db, input: { rfp_id: string; required_artifact_id: string; kind: "form" | "document"; actor_id: string }): { ok: boolean; message: string } {
  if (!input.actor_id) return { ok: false, message: "Moving a form needs a named person." };
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id || a.merged_into) return { ok: false, message: "That one is gone. Reload to see the list." };
  const where = input.kind === "form" ? "Forms" : "Appendices";
  if (a.kind === input.kind) return { ok: true, message: `${a.name} is already under ${where}.` };
  db.update(required_artifacts)
    .set({ kind: input.kind, timing: a.timing ?? "with_bid", sorted_ai_run_id: null })
    .where(eq(required_artifacts.required_artifact_id, a.required_artifact_id))
    .run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `forms-${input.rfp_id}-${Date.now()}`,
    event_type: MOVE_EVENT,
    actor_type: "user",
    actor_id: input.actor_id,
    previous_state: a.kind,
    new_state: input.kind,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name },
  });
  return { ok: true, message: `${a.name} moved to ${where}.` };
}

/**
 * Sorts this RFP's forms that aren't sorted yet: the name pass, then one fast read of what's
 * left with the passages they came from. Never throws: a failed read is recorded and leaves
 * the rows unsorted, so the page offers "Sort these forms" again.
 */
export async function sortRequiredForms(db: Db, gateway: Pick<AiGateway, "generate">, rfp_id: string, correlation_id: string, actor = { type: "system" as "system" | "user", id: ACTOR }): Promise<SortResult> {
  const all = () => db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  let merged = 0;
  for (const m of preMerges(all())) if (mergeRows(db, m)) merged++;

  const live = all().filter((a) => !a.merged_into);
  const rekind = new Set(staleKindForms(db, rfp_id).map((a) => a.required_artifact_id));
  if (!live.some((a) => a.timing === null) && !rekind.size) {
    if (merged) record(db, rfp_id, correlation_id, actor, { sorted: 0, merged, ai_run_id: null });
    return { status: "skipped", sorted: 0, moved: 0, merged, message: merged ? `${merged} repeated ${merged === 1 ? "form" : "forms"} merged.` : "Every form is already sorted.", ai_run_id: null };
  }

  // Sorted rows go in too, so a new row can be read as a repeat of one already there.
  const forms = live.map((row, i) => ({ ref: `F${i + 1}`, row }));
  const refs = new Map(forms.map((f) => [f.ref, f.row.required_artifact_id] as const));
  let ai_run_id: string | null = null;
  try {
    const run = await gateway.generate(requiredFormsReaderTask, { forms: forms.map((f) => ({ id: f.ref, name: f.row.name })), excerpts: excerptsFor(db, forms) }, { rfp_id, correlation_id });
    ai_run_id = run.ai_run_id;
    if (run.output.status !== "ok" || !run.output.result) throw new Error(`The AI declined to sort them${run.output.failure?.summary ? ` (${run.output.failure.summary.trim().replace(/\.$/, "")})` : ""}.`);
    const r = applyFormSort(db, refs, run.output.result.forms, run.ai_run_id, rekind);
    merged += r.merged.length;
    record(db, rfp_id, correlation_id, actor, { sorted: r.sorted, merged, moved: r.moved, ai_run_id });
    const left = unsortedForms(db, rfp_id).length;
    const message = [
      r.sorted || !rekind.size ? `${r.sorted} ${r.sorted === 1 ? "form" : "forms"} sorted` : "",
      rekind.size ? `${r.moved} moved between forms and appendices` : "",
      merged ? `${merged} ${merged === 1 ? "repeat" : "repeats"} merged` : "",
      left ? `${left} still not sorted` : "",
    ]
      .filter(Boolean)
      .join(", ");
    return { status: "ok", sorted: r.sorted, moved: r.moved, merged, message: `${message.charAt(0).toUpperCase()}${message.slice(1)}.`, ai_run_id };
  } catch (err) {
    const reason = plainError(err);
    record(db, rfp_id, correlation_id, actor, { sorted: 0, merged, ai_run_id, failed: reason });
    return { status: "failed", sorted: 0, moved: 0, merged, message: `The forms weren't sorted. ${reason}`, ai_run_id };
  }
}

function record(db: Db, rfp_id: string, correlation_id: string, actor: { type: "system" | "user"; id: string }, m: { sorted: number; merged: number; moved?: number; ai_run_id: string | null; failed?: string }) {
  emit(db, {
    rfp_id,
    correlation_id,
    event_type: SORT_EVENT,
    actor_type: actor.type,
    actor_id: actor.id,
    reason: m.failed ? `Not sorted: ${m.failed}` : `${m.sorted} sorted, ${m.merged} merged${m.moved ? `, ${m.moved} moved` : ""}`,
    metadata: { sorted: m.sorted, merged: m.merged, ...(m.moved ? { moved: m.moved } : {}), ai_run_id: m.ai_run_id, ...(m.failed ? { failed: m.failed } : {}) },
  });
}
