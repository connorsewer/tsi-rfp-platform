import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages } from "@/lib/domain/schema";
import { latestStepJob } from "@/lib/chain/steps";
import { latestCoverage } from "@/lib/library/coverage";
import { splits } from "@/lib/log/timed";
import { peopleNames } from "@/lib/people/roster";
import { twinsOfRows } from "./answer-cell-twins";
import { destinations } from "./destinations";
import { headingPrints } from "./heading-print";
import { lessonsHeld } from "./learned";
import type { RowsRead } from "./list-confirm";
import { inDocumentOrder, isHeading, levelOf } from "./outline";
import { outlineHeld } from "./outline-held";
import type { RequirementView } from "./requirements-view";

export type ListRow = ReturnType<typeof inDocumentOrder>[number];
export type Splits = ReturnType<typeof splits>;
type Scan = NonNullable<RequirementView["scan"]>;

/**
 * The list's outline facts, which a change to one row's own records leaves alone. It holds no row a view reads
 * words, writer, expert or a decision from. Places, prints, twins and paths read row words: a kept frame is keyed on them.
 */
export function listFrame(db: Db, rfp_id: string, reqs: readonly ListRow[] = inDocumentOrder(db, rfp_id), s: Splits = splits()) {
  const order = [...reqs];
  const roster = s.part("people", () => peopleNames(db));
  const read = s.part("coverage", () => latestCoverage(db, rfp_id));
  const libraryByReq = new Map((read?.rows ?? []).map((r) => [r.requirement_id, r] as const));
  const coverageJob = latestStepJob(db, rfp_id, "coverage");
  // D-585: a row's name is the one every page uses ("#69a" for a row a person added below #69). The number
  // column is that name, except a heading's: its label, or its level ("H2"), since its words sit beside it.
  // D-587: labels are restored file by file.
  const outline = s.part("outline", () => outlineHeld(db, rfp_id, order));
  const { fileOf, restored, names } = outline;
  const byId = new Map(order.map((r) => [r.requirement_id, r] as const));
  const pathOf = (id: string) => (outline.pathIds.get(id) ?? []).map((h) => byId.get(h)!);
  const listRows: RowsRead = { rows: order, fileOf, labels: restored, paths: new Map(order.map((r) => [r.requirement_id, pathOf(r.requirement_id)] as const)) };
  const labelOf = (r: Pick<ListRow, "requirement_id" | "kind" | "heading_level" | "source_label">) =>
    isHeading(r) ? (r.source_label ? (restored.get(r.source_label) ?? r.source_label) : `H${levelOf(r)}`) : names.get(r.requirement_id)!;
  const labelById = new Map(order.map((r) => [r.requirement_id, labelOf(r)] as const));
  const lessons = s.part("lessons", () => lessonsHeld(db, rfp_id));
  const twinOf = s.part("twins", () => twinsOfRows(db, rfp_id, order, fileOf));
  const scanOf = s.part("scans", () => scanStyles(db, order));
  const gone = s.part("gone", () => passagesGone(db, order));
  const goes = s.part("places", () => destinations(db, rfp_id, roster, listRows));
  const prints = s.part("prints", () => headingPrints(db, rfp_id, { rows: order, paths: listRows.paths, roster }));
  return {
    rfp_id,
    ids: order.map((r) => r.requirement_id),
    /** Every row's id in the list, a removed one included (it shows struck through). */
    listed: new Set(byId.keys()),
    roster,
    read,
    libraryByReq,
    coverageJob,
    fileOf,
    labels: restored,
    paths: listRows.paths!,
    names,
    pathOf,
    labelOf,
    labelById,
    lessons,
    twinOf,
    scanOf,
    gone,
    goes,
    prints,
  };
}
export type ListFrame = ReturnType<typeof listFrame>;

/** The rows whose passages are all gone from their file's current read (a kept row after Read again cut it differently). */
export function passagesGone(db: Db, reqs: ReadonlyArray<{ requirement_id: string; passage_ids?: string[] | null }>): Set<string> {
  const ids = [...new Set(reqs.flatMap((r) => r.passage_ids ?? []))];
  const found = new Set<string>();
  for (let k = 0; k < ids.length; k += 500)
    for (const p of db.select({ id: document_passages.passage_id }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(k, k + 500))).all()) found.add(p.id);
  return new Set(reqs.filter((r) => (r.passage_ids ?? []).length > 0 && !(r.passage_ids ?? []).some((id) => found.has(id))).map((r) => r.requirement_id));
}

/** Each row read from a scanned page: how, how clearly and the doubtful words. Whether its words still wait on a person is `rowParts`'s. */
function scanStyles(db: Db, reqs: ReadonlyArray<{ requirement_id: string; passage_ids?: string[] | null }>): Map<string, Omit<Scan, "open">> {
  const ids = [...new Set(reqs.flatMap((r) => r.passage_ids ?? []))];
  const style = new Map<string, NonNullable<(typeof document_passages.$inferSelect)["style"]["ocr"]>>();
  for (let k = 0; k < ids.length; k += 500) {
    for (const p of db.select({ id: document_passages.passage_id, style: document_passages.style }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(k, k + 500))).all()) if (p.style.ocr) style.set(p.id, p.style.ocr);
  }
  const out = new Map<string, Omit<Scan, "open">>();
  if (!style.size) return out;
  for (const r of reqs) {
    const found = (r.passage_ids ?? []).flatMap((id) => (style.has(id) ? [style.get(id)!] : []));
    if (!found.length) continue;
    const sure = found.filter((o) => o.confidence != null);
    out.set(r.requirement_id, {
      source: found.some((o) => o.source === "picture") ? "picture" : "layer",
      confidence: sure.length ? Math.round(sure.reduce((n, o) => n + o.confidence!, 0) / sure.length) : null,
      doubtful: found.flatMap((o) => o.doubtful),
    });
  }
  return out;
}
