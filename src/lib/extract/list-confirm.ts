import { desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, package_items, requirement_confirmations, requirement_reads, source_references } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { refusal, type RefusalKey } from "@/lib/actions/refusals";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { isHeading, inDocumentOrder } from "./outline";
import { scansOf } from "@/lib/ingest/passages/store";
import { textOpenByFile } from "./text-check";

/**
 * Parsing step 3 (D-196). A person reads a file's requirements list beside the RFP's own pages and
 * confirms it: from then on the list says who confirmed it and when, and Draft can start from it.
 * A confirm counts for the read it was given on; a later read of the file (Read again, Read this
 * file) asks for a fresh one. Corrections people make after confirming leave it standing: they are
 * people's own words on the list. AI never confirms (rule 12): the act is a person's press.
 */

export interface FileListState {
  package_item_id: string;
  name: string;
  requirement_read_id: string;
  read_at: string;
  /** Every passage accounted for and every row checked by the second read. */
  complete: boolean;
  /** Passages no read gave a kind. */
  unread: number;
  /** Rows the second read didn't reach. */
  read_once: number;
  /** Scanned pages not yet read, and scanned pages that couldn't be (parsing step 4); named in the refusal. */
  scan_pending: number[];
  pages_not_read: number[];
  /** The file's live rows, headings left out, and the questions among them. */
  rows: number;
  questions: number;
  /** Rows the two reads differ on, waiting for a person to pick the kind. */
  to_confirm: number;
  /** Rows read from a scanned page whose words no person has checked against the scan yet (parsing step 4). */
  text_open: number;
  /** The confirm that counts: given on the latest read. */
  confirmed: { by: string; at: string } | null;
  /** A confirm given on an earlier read, which the latest read set aside. */
  earlier: { by: string; at: string } | null;
}

/** What finding a row's file reads: its first passage, else its citations. */
type FileRow = { requirement_id: string; passage_ids: string[] | null; source_reference_ids: string[] };

/**
 * The file each live row came from: the file of its first passage, or for a row read before
 * passages (or added with a citation) the one file all its citations name. Hand-added rows without
 * a citation, and rows citing several files, belong to no file.
 */
export function fileOfRows(db: Db, rfp_id: string, rows: readonly FileRow[] = inDocumentOrder(db, rfp_id)): Map<string, string | null> {
  const firstPassage = new Map(rows.filter((r) => r.passage_ids?.length).map((r) => [r.requirement_id, r.passage_ids![0]] as const));
  const passageIds = [...new Set(firstPassage.values())];
  const passageFile = new Map(
    passageIds.length
      ? db.select({ id: document_passages.passage_id, file: document_passages.package_item_id }).from(document_passages).where(inArray(document_passages.passage_id, passageIds)).all().map((p) => [p.id, p.file] as const)
      : [],
  );
  // A row whose passage the file's current read no longer has (Read again cut it differently) finds its file by its citations.
  const refIds = [...new Set(rows.filter((r) => !passageFile.has(firstPassage.get(r.requirement_id) ?? "")).flatMap((r) => r.source_reference_ids))];
  const refFile = new Map(
    refIds.length
      ? db
          .select({ id: source_references.source_reference_id, type: source_references.source_object_type, file: source_references.source_object_id })
          .from(source_references)
          .where(inArray(source_references.source_reference_id, refIds))
          .all()
          .filter((r) => r.type === "package_item")
          .map((r) => [r.id, r.file] as const)
      : [],
  );
  return new Map(
    rows.map((r) => {
      const file = passageFile.get(firstPassage.get(r.requirement_id) ?? "");
      if (file) return [r.requirement_id, file] as const;
      const files = new Set(r.source_reference_ids.map((id) => refFile.get(id)).filter((f) => f !== undefined));
      return [r.requirement_id, files.size === 1 ? [...files][0] : null] as const;
    }),
  );
}

export function listStates(db: Db, rfp_id: string): FileListState[] {
  const latest = new Map<string, typeof requirement_reads.$inferSelect>();
  for (const r of db.select().from(requirement_reads).where(eq(requirement_reads.rfp_id, rfp_id)).orderBy(desc(requirement_reads.read_at), sql`rowid desc`).all())
    if (!latest.has(r.package_item_id)) latest.set(r.package_item_id, r);
  if (!latest.size) return [];
  const names = new Map(
    db
      .select({ id: package_items.package_item_id, name: package_items.original_filename, display: package_items.normalized_display_name })
      .from(package_items)
      .where(inArray(package_items.package_item_id, [...latest.keys()]))
      .all()
      .map((f) => [f.id, f.name ?? f.display] as const),
  );
  const confirms = new Map<string, typeof requirement_confirmations.$inferSelect>();
  // The latest first; rowid breaks a tie within the same instant.
  for (const c of db.select().from(requirement_confirmations).where(eq(requirement_confirmations.rfp_id, rfp_id)).orderBy(desc(requirement_confirmations.confirmed_at), sql`rowid desc`).all())
    if (!confirms.has(c.package_item_id)) confirms.set(c.package_item_id, c);

  const rows = inDocumentOrder(db, rfp_id).filter((r) => !isHeading(r));
  const fileOf = fileOfRows(db, rfp_id, rows);
  const textOpen = textOpenByFile(db, rfp_id);
  const scans = scansOf(db, [...latest.keys()]);
  const count = (file: string, pick: (r: (typeof rows)[number]) => boolean) => rows.filter((r) => fileOf.get(r.requirement_id) === file && pick(r)).length;

  return [...latest.values()]
    .filter((r) => names.has(r.package_item_id))
    .map((r) => {
      const c = confirms.get(r.package_item_id);
      const said = c ? { by: c.confirmed_by, at: c.confirmed_at } : null;
      return {
        package_item_id: r.package_item_id,
        name: names.get(r.package_item_id)!,
        requirement_read_id: r.requirement_read_id,
        read_at: r.read_at,
        complete: r.complete,
        unread: r.unaccounted_ids.length,
        read_once: r.by_kind.read_once ?? 0,
        scan_pending: scans.get(r.package_item_id)?.pending ?? [],
        pages_not_read: (scans.get(r.package_item_id)?.not_read ?? []).map((n) => n.page),
        rows: count(r.package_item_id, () => true),
        questions: count(r.package_item_id, (x) => x.kind === "question"),
        to_confirm: count(r.package_item_id, (x) => !!x.second_read_kind),
        text_open: textOpen.get(r.package_item_id) ?? 0,
        confirmed: c && c.requirement_read_id === r.requirement_read_id ? said : null,
        earlier: c && c.requirement_read_id !== r.requirement_read_id ? said : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Why a file's list can't be confirmed as it stands, or null when it can. */
export function confirmRefusal(state: FileListState | undefined): ActionRefusal | null {
  const key = ((): RefusalKey | null => {
    if (!state) return "list_no_read";
    if (state.confirmed) return "list_confirmed";
    return null;
  })();
  if (key) return refusal(key);
  if (!state!.complete) return refusal("list_not_whole", { unread: state!.unread, read_once: state!.read_once, pending: state!.scan_pending, pages_not_read: state!.pages_not_read });
  if (state!.to_confirm > 0) return refusal("list_kinds_open", { count: state!.to_confirm });
  if (state!.text_open > 0) return refusal("list_text_open", { count: state!.text_open });
  return null;
}

/** Records a person's confirm of one file's list, on its latest read, with an event in the RFP's activity. */
export function confirmList(db: Db, input: { rfp_id: string; package_item_id: string; actor_id: string }): { ok: true; message: string } | ActionRefusal {
  const state = listStates(db, input.rfp_id).find((s) => s.package_item_id === input.package_item_id);
  const refused = confirmRefusal(state);
  if (refused) return refused;
  const s = state!;
  const row = db
    .insert(requirement_confirmations)
    .values({ rfp_id: input.rfp_id, package_item_id: s.package_item_id, requirement_read_id: s.requirement_read_id, confirmed_by: input.actor_id, rows: s.rows, questions: s.questions })
    .returning()
    .get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirements.confirmed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: `requirements-confirmed-${row.requirement_confirmation_id}`,
    related_object_type: "package_item",
    related_object_id: s.package_item_id,
    metadata: { requirement_read_id: s.requirement_read_id, rows: s.rows, questions: s.questions },
  });
  return { ok: true, message: `Confirmed the list of ${s.rows} ${s.rows === 1 ? "row" : "rows"}, under your name.` };
}
