import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events, workflow_events } from "@/lib/domain/schema";
import type { SourceLocator } from "@/lib/domain/source-reference";
import { isClassifying } from "@/lib/intake/auto-classify";
import { classificationFailures, convertedRfpName, duplicateCandidates, intakeDetail, portalDocuments, routedOwners } from "@/lib/intake/intake";
import { decisionItem } from "@/lib/intake/intake-view";
import { routeStatus } from "@/lib/intake/route-link";
import { peopleNames } from "@/lib/people/roster";

/**
 * What an intake item's page shows: the page renders it, and Ask reads it
 * through the intake item's view. Null when the item doesn't exist. The queue beside it and the
 * outcome form's choices stay with the page.
 */
export function intakeDetailPage(db: Db, intake_event_id: string) {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) return null;
  const detail = intakeDetail(db, intake_event_id);
  const failure = classificationFailures(db).get(intake_event_id);
  const duplicates = duplicateCandidates(db, intake_event_id); // a page read never rewrites a classification
  const convertedName = convertedRfpName(db, row.converted_rfp_id);
  const roster = peopleNames(db);
  const events = db.select().from(workflow_events).where(eq(workflow_events.intake_event_id, intake_event_id)).orderBy(asc(workflow_events.sequence)).all();
  const citations = (events.findLast((e) => e.event_type === "intake_event.classified")?.metadata as { citations?: Array<SourceLocator & { verbatim?: boolean }> } | undefined)?.citations ?? [];
  const classified = row.classification !== "unclassified" && !failure;
  const reading = !classified && !failure && isClassifying(intake_event_id);
  const item = decisionItem(db, row, Boolean(failure));
  const routedTo = row.review_outcome === "routed" ? routedOwners(db, [intake_event_id]).get(intake_event_id) : undefined;
  const route = row.review_outcome === "routed" ? routeStatus(db, intake_event_id) : null;
  // An outcome moves on to the next item still waiting, oldest first after this one, or back to the list.
  const waiting = db.select({ id: intake_events.intake_event_id }).from(intake_events).where(isNull(intake_events.review_outcome)).orderBy(asc(intake_events.received_datetime)).all().map((w) => w.id);
  const at = waiting.indexOf(intake_event_id);
  const nextId = [...waiting.slice(at + 1), ...waiting.slice(0, Math.max(at, 0))].find((id) => id !== intake_event_id);
  // The step line above an item still waiting: where it stands in that queue, and the one before it.
  const step = at >= 0 ? { at, count: waiting.length, prevId: waiting.length > 1 ? waiting[(at - 1 + waiting.length) % waiting.length] : null } : null;
  const decided = row.converted_rfp_id || row.review_outcome;
  const documents = portalDocuments(detail.portal);
  const fileCount = detail.files.length + documents.length;
  const portalName = detail.portal?.source_name ?? row.portal_name ?? "the portal";
  const noticeUrl = detail.portal?.url ?? row.portal_url;
  // Retention cleared this notice's staged files (the nightly purge lists the notices it cleared),
  // so they read as cleared rather than missing from this copy of the site.
  const filesCleared = Boolean(
    db
      .select({ one: sql`1` })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "retention.purged"), sql`exists (select 1 from json_each(${workflow_events.metadata}, '$.intake_cleared') where value = ${intake_event_id})`))
      .get(),
  );
  return { row, detail, filesCleared, failure, duplicates, convertedName, roster, events, citations, classified, reading, item, routedTo, route, nextId, step, decided, documents, fileCount, portalName, noticeUrl };
}

export type IntakeDetailPage = NonNullable<ReturnType<typeof intakeDetailPage>>;
