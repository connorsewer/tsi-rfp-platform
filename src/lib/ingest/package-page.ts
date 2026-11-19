import { asc, eq } from "drizzle-orm";
import { latestStepJob } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { document_chunks, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { isJobLive } from "@/lib/extract/jobs";
import { filesToRead, markedSinceLastRead, readBefore, requirementFilesOf, rowsFromUnreadFiles } from "@/lib/extract/sources";
import { packageChanges, READABLE } from "@/lib/ingest/add-files";
import { KEEP_UNREAD } from "@/lib/ingest/file-roles";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { corrections, rounds } from "@/lib/ingest/corrections";
import { missingState } from "@/lib/ingest/missing";
import { lastTriageEvent, latestChecklist, triageDefaults } from "@/lib/ingest/stage-checks";
import { peopleNames } from "@/lib/people/roster";

/**
 * What Files and checks shows: the page renders it, and Ask reads it
 * through the package's view. Null when the RFP doesn't exist.
 */
export function packagePage(db: Db, rfp_id: string) {
  const rfp = db.select({ state: rfp_opportunities.package_completeness_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const items = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).orderBy(asc(package_items.original_filename)).all();
  // Count and first locator per file; "Show text" opens the file at its first chunk.
  const chunkStats = new Map<string, { n: number; first: string }>();
  for (const c of db
    .select({ id: document_chunks.package_item_id, locator: document_chunks.locator_value })
    .from(document_chunks)
    .where(eq(document_chunks.rfp_id, rfp_id))
    .orderBy(asc(document_chunks.package_item_id), asc(document_chunks.ordinal))
    .all()) {
    const hit = chunkStats.get(c.id);
    if (hit) hit.n++;
    else chunkStats.set(c.id, { n: 1, first: c.locator });
  }
  const checklist = latestChecklist(db, rfp_id);
  const attestedBy = attestedOf(db, rfp_id, checklist);
  const missing = missingState(db, rfp_id);
  const changes = packageChanges(db, rfp_id);
  const addenda = addendaToCheck(db, rfp_id);
  const notInventoried = new Set(changes.since_inventory.map((f) => f.package_item_id));
  const roster = peopleNames(db);
  // What a person corrected on a file, which the inventory leaves alone when it runs again.
  const corrected = corrections(db, rfp_id);
  const years = rounds(db, rfp_id);
  // Until requirements are read, or while files wait to be typed, the act is the first read.
  const unread = !db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get();
  const firstRead = unread || changes.since_inventory.length > 0;
  const reading = isJobLive(latestStepJob(db, rfp_id, "inventory"));
  // Which files requirements are read from, rows still there from a file no longer read,
  // and files marked Read since the last read. The last two wait on Read the RFP again.
  const readsBefore = readBefore(db, rfp_id);
  const sources = requirementFilesOf(items, readsBefore);
  const readsRequirements = new Set(filesToRead(sources));
  const fromUnread = unread ? new Map<string, number>() : rowsFromUnreadFiles(db, rfp_id);
  const markedSinceRead = unread ? [] : markedSinceLastRead(db, rfp_id);

  const state = rfp.state ?? "not_started";
  // One status line that agrees with the record. The stored state can say attested
  // with no attestation on file (seeded or older data); the record wins, and the pill is left out.
  const pillAgrees = !!attestedBy || state !== "complete_attested";
  const filesSinceAttest = attestedBy ? changes.since_attestation.length : 0;
  const defaults = triageDefaults(db, rfp_id);
  return { items, chunkStats, checklist, attestedBy, missing, changes, addenda, notInventoried, roster, corrected, unread, firstRead, reading, state, pillAgrees, filesSinceAttest, defaults, readsRequirements, readsBefore, fromUnread, markedSinceRead, years };
}

export type PackagePage = NonNullable<ReturnType<typeof packagePage>>;

/**
 * Who attested the package, and when. D-151: the Triage attestation, not a later stage's check, is who attested the package.
 * An older or seeded attestation with no checklist row still says who attested and when.
 */
export function attestedOf(db: Db, rfp_id: string, checklist = latestChecklist(db, rfp_id)): { by: string; at: string } | null {
  const triage = lastTriageEvent(db, rfp_id);
  return triage ? { by: triage.actor_id, at: triage.event_at } : checklist?.attested_by && checklist.attested_at ? { by: checklist.attested_by, at: checklist.attested_at } : null;
}

/**
 * D-283: what Signet did with a file, on Files: read it for Ask and drafting, and listed its requirements or not.
 * Derived from what every read already writes (`text_extracted_at`, the Read choice and type, the rows and the
 * marks since the last read), so a file read before D-283 shows its state with nothing new recorded. Text is
 * taken out as a file is added, so a readable file with none is one whose read failed; nothing retries it.
 */
export function whatSignetDid(
  item: Pick<typeof package_items.$inferSelect, "package_item_id" | "document_type" | "text_extracted_at" | "original_filename" | "normalized_display_name">,
  page: { readsRequirements: Set<string>; unread: boolean; markedSinceRead: string[] },
): string {
  if (item.document_type === KEEP_UNREAD) return "Kept without reading";
  if (!item.text_extracted_at) return READABLE.test(item.original_filename ?? item.normalized_display_name) ? "Could not read it" : "Stored, no text";
  if (!page.readsRequirements.has(item.package_item_id)) return "Read, not listed";
  return page.unread || page.markedSinceRead.includes(item.package_item_id) ? "Read, listing waits" : "Read and listed";
}
