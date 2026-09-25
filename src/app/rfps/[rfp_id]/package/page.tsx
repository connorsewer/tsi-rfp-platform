import { and, asc, desc, eq } from "drizzle-orm";
import { CircleDashed, Info } from "lucide-react";
import { RunExtraction } from "@/components/extract/run-extraction";
import { AddFilesDialog } from "@/components/package/add-files-dialog";
import { AddendumCheck } from "@/components/package/addendum-check";
import { FileCorrection } from "@/components/package/file-correction";
import { type ChecklistDefaults } from "@/components/package/attest-form";
import { AttestSheet } from "@/components/package/attest-sheet";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { EmptyState } from "@/components/tsi/empty-state";
import { SectionHeading } from "@/components/tsi/page-header";
import { StatePill } from "@/components/tsi/state-pill";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/domain/db";
import { document_chunks, extracted_fields, package_items, people, portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { packageChanges } from "@/lib/ingest/add-files";
import { corrections } from "@/lib/ingest/corrections";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { canStartExtraction } from "@/lib/ingest/portal-checklist";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { me } from "@/lib/shell/me";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { addFiles, attest, checkAddendumAction, correctFile, inventory } from "./actions";

export const metadata = { title: "Files · TSI RFX" };
export const dynamic = "force-dynamic";

function fileSize(bytes: number | null): string {
  return bytes === null ? "" : formatBytes(bytes);
}

/** "a.pdf, b.xlsx (Addendum 2); c.pdf": names grouped under the note they were added with. */
function fileList(files: { original_filename: string; note: string | null }[]): string {
  const byNote = new Map<string | null, string[]>();
  for (const f of files) byNote.set(f.note, [...(byNote.get(f.note) ?? []), f.original_filename]);
  return [...byNote].map(([note, names]) => (note ? `${names.join(", ")} (${note})` : names.join(", "))).join("; ");
}


/**
 * docs/ui/pages/package.md Files (WO-UI-23). Completeness and the attestation on the left,
 * the file table on the right; a file's text opens in the evidence panel.
 */
export default async function FilesPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/package">) {
  const signed = await me();
  const { rfp_id } = await params;
  // "Note as a gap" on a suspected-missing line: the attestation opens with that name in its known gaps.
  const gapParam = (await searchParams).gap;
  const gap = typeof gapParam === "string" && gapParam.trim() ? gapParam.trim().slice(0, 200) : null;
  const db = getDb();

  const rfp = db.select({ state: rfp_opportunities.package_completeness_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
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
  const checklist = db.select().from(portal_checklists).where(eq(portal_checklists.rfp_id, rfp_id)).orderBy(desc(portal_checklists.attested_at)).get();
  // Audit RF-04: Activity reads the attestation event. When an older or seeded attestation has no
  // checklist row, the event still says who attested and when, so Files agrees with Activity.
  const attestEvent = checklist
    ? null
    : db
        .select({ actor_id: workflow_events.actor_id, event_at: workflow_events.event_at })
        .from(workflow_events)
        .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "portal_checklist.attested")))
        .orderBy(desc(workflow_events.sequence))
        .get();
  const lastInventory = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package.inventory_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const suspectedMissing = (lastInventory?.metadata.suspected_missing as string[] | undefined) ?? [];
  const changes = packageChanges(db, rfp_id);
  const addenda = addendaToCheck(db, rfp_id);
  const notInventoried = new Set(changes.since_inventory.map((f) => f.package_item_id));
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  // AE-2: what a person corrected on a file, which the inventory leaves alone when it runs again.
  const corrected = corrections(db, rfp_id);
  const canEdit = signed.role !== "viewer";

  const state = rfp?.state ?? "not_started";
  const extractionOpen = canStartExtraction(db, rfp_id);
  const extracted = !!db.select({ id: extracted_fields.extracted_field_id }).from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).limit(1).get();
  // Audit D-04: one status line that agrees with the record. The stored state can say attested
  // with no attestation on file (seeded or older data); the record wins, and the pill is left out.
  const pillAgrees = !!checklist || !!attestEvent || state !== "complete_attested";
  // Before any attestation the line under it already says what attesting unlocks.
  const extractionLine = extracted || !checklist ? null : extractionOpen ? "Extraction can start." : "Extraction starts after a person attests the package.";
  const filesSinceAttest = checklist ? changes.since_attestation.length : 0;
  // The attestation is one button; its sheet opens on its own only while a gap is being noted.
  const attestOpen = !!gap;
  // Columns with nothing to say are left out.
  const showVersion = items.some((i) => i.version_status !== "unknown" || changes.superseded_by.has(i.package_item_id));
  const showPages = items.some((i) => i.page_count !== null);
  const showRequired = items.some((i) => i.required_for_response);
  const showSize = items.some((i) => i.size_bytes !== null);
  const defaults: ChecklistDefaults | null = checklist
    ? {
        portal_name: checklist.portal_name,
        portal_url: checklist.portal_url,
        checks: Object.fromEntries(PORTAL_CHECK_LABELS.map(([key]) => [key, checklist[key]])),
        package_complete: checklist.package_complete,
        known_gaps: gap && !checklist.known_gaps.includes(gap) ? [...checklist.known_gaps, gap] : checklist.known_gaps,
        access_blockers: checklist.access_blockers,
      }
    : gap
      ? { portal_name: "", portal_url: "", checks: {}, package_complete: false, known_gaps: [gap], access_blockers: [] }
      : null;

  return (
    <div className="@container">
      <div className="grid gap-8 @min-[1000px]:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="complete-h" className="flex flex-col gap-3">
            <SectionHeading id="complete-h" title="Completeness" />
            {(pillAgrees || extractionLine) && (
              <div className="flex flex-wrap items-center gap-2">
                {pillAgrees && <StatePill state={state} done={state === "complete_attested"} />}
                {extractionLine && <span className="text-table text-muted-foreground">{extractionLine}</span>}
              </div>
            )}
            {checklist ? (
              <div className="flex flex-col gap-0.5 text-table">
                <p>
                  Attested by <b className="font-semibold">{actorName(checklist.attested_by, roster)}</b> on {formatDateTime(checklist.attested_at)}
                  {filesSinceAttest > 0 && `, before ${filesSinceAttest === 1 ? "one file" : `${filesSinceAttest} files`} arrived`}
                </p>
                {checklist.known_gaps.length > 0 && <p className="text-muted-foreground">Known gaps: {checklist.known_gaps.join("; ")}</p>}
                {checklist.access_blockers.length > 0 && <p className="text-muted-foreground">Access blockers: {checklist.access_blockers.join("; ")}</p>}
                {checklist.known_gaps.length === 0 && checklist.access_blockers.length === 0 && <p className="text-muted-foreground">No gaps or access blockers recorded.</p>}
              </div>
            ) : attestEvent ? (
              <p className="text-table">
                Attested by <b className="font-semibold">{actorName(attestEvent.actor_id, roster)}</b> on {formatDateTime(attestEvent.event_at)}
              </p>
            ) : (
              <p className="text-table text-muted-foreground">Not attested yet. Attesting is what unlocks extraction.</p>
            )}
            <div>
              <AttestSheet
                key={gap ?? "attest"}
                rfpId={rfp_id}
                actorId={signed.actorId}
                defaults={defaults}
                submit={attest}
                defaultOpen={attestOpen}
                primary={(!checklist && !attestEvent) || filesSinceAttest > 0}
                title={checklist || attestEvent ? "Attest again" : "Attest the package"}
                description={
                  !checklist && !attestEvent
                    ? "Nine checks, the gaps you know about and the blockers you hit."
                    : gap
                      ? `Adds "${gap}" to the known gaps. Check the rest and attest; the earlier record is kept.`
                      : filesSinceAttest > 0
                        ? "Files arrived after the last attestation. Starts from the last record; the earlier ones are kept."
                        : "Starts from the last record. A new attestation is a new row; the earlier ones are kept."
                }
              />
            </div>
          </section>

          {suspectedMissing.length > 0 && (
            <section aria-labelledby="missing-h" className="flex flex-col gap-2 border-t border-border pt-5">
              <SectionHeading id="missing-h" as="h3" title="Suspected missing" meta={suspectedMissing.length} />
              <ul className="flex flex-col gap-1.5 text-table">
                {suspectedMissing.map((name) => {
                  const noted = !!checklist?.known_gaps.some((g) => g.toLowerCase().includes(name.toLowerCase()));
                  return (
                    <li key={name} className="flex items-start gap-2 text-pretty">
                      <CircleDashed aria-hidden className="mt-0.5 size-3.5 shrink-0 text-gov-unverified" />
                      <span className="min-w-0 flex-1">
                        {name}
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-meta">
                          <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} defaultNote={name} asLink />
                          {noted ? <span className="text-muted-foreground">Noted as a gap</span> : <TextLink href={`?gap=${encodeURIComponent(name)}`}>Note as a gap</TextLink>}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </aside>

        <section aria-labelledby="files-h" className="order-first flex min-w-0 flex-col gap-3 @min-[1000px]:order-none">
          <SectionHeading
            id="files-h"
            title="Files"
            meta={items.length}
            actions={
              <>
                <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} />
                <RunExtraction rfpId={rfp_id} start={inventory} running={isJobLive(latestStepJob(db, rfp_id, "inventory"))} label={items.length ? "Run inventory again" : "Run inventory"} />
              </>
            }
          />
          {(changes.since_inventory.length > 0 || (changes.since_attestation.length > 0 && checklist)) && (
            <div role="status" className="flex items-start gap-2 rounded-sm bg-surface-subtle px-3 py-2 text-table">
              <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <div className="grid gap-1 text-pretty">
                {changes.since_inventory.length > 0 && (
                  <p>
                    <b className="font-semibold">
                      {changes.since_inventory.length === 1 ? "One file arrived" : `${changes.since_inventory.length} files arrived`}{" "}
                      {changes.inventory_ran ? "after the last inventory" : "after the RFP was created"}
                    </b>{" "}
                    and {changes.since_inventory.length === 1 ? "isn't" : "aren't"} typed yet: {fileList(changes.since_inventory)}. Run inventory again.
                  </p>
                )}
                {changes.since_attestation.length > 0 && checklist && (
                  <p className={changes.since_inventory.length > 0 ? "text-muted-foreground" : undefined}>
                    {actorName(checklist.attested_by, roster)} attested the package on {formatDateTime(checklist.attested_at)}, before{" "}
                    {changes.since_attestation.length === 1 ? "one file" : `${changes.since_attestation.length} files`} arrived
                    {changes.since_inventory.length > 0 ? "" : `: ${fileList(changes.since_attestation)}`}. Attest again once you&rsquo;ve checked{" "}
                    {changes.since_attestation.length === 1 ? "it" : "them"}.
                  </p>
                )}
              </div>
            </div>
          )}
          <AddendumCheck impacts={addenda} check={checkAddendumAction.bind(null, rfp_id)} />
          {items.length === 0 ? (
            <EmptyState
              variant="panel"
              title="No files yet"
              body={
                <>
                  Use Add files, or convert an intake item that carries files.
                </>
              }
            />
          ) : (
            <Table className="border-t border-border" aria-label="Package files">
              <TableHeader>
                <TableRow>
                  <TableHead>File</TableHead>
                  <TableHead hide="xl">Type</TableHead>
                  {showVersion && <TableHead>Version</TableHead>}
                  {showRequired && <TableHead>Required</TableHead>}
                  {showPages && (
                    <TableHead hide="2xl" numeric>
                      Pages
                    </TableHead>
                  )}
                  {showSize && (
                    <TableHead hide="2xl" numeric>
                      Size
                    </TableHead>
                  )}
                  <TableHead hide="2xl" numeric>
                    Passages
                  </TableHead>
                  <TableHead>
                    <span className="sr-only">Text</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const chunks = chunkStats.get(item.package_item_id);
                  const name = item.original_filename ?? item.normalized_display_name;
                  const superseded = changes.superseded_by.has(item.package_item_id);
                  const fix = corrected.get(item.package_item_id);
                  const fixNote = fix ? `Corrected by ${actorName(fix.by, roster)}` : undefined;
                  return (
                    <TableRow key={item.package_item_id} className={cn(superseded && "text-muted-foreground")}>
                      <TableCell className="max-w-[12rem] truncate font-semibold @2xl:max-w-[320px]" title={item.checksum ? `${name}\nsha256 ${item.checksum}` : name}>
                        {name}
                      </TableCell>
                      <TableCell hide="xl" className={cn("whitespace-nowrap", notInventoried.has(item.package_item_id) && !fix?.fields.has("document_type") && "text-tertiary")} title={fix?.fields.has("document_type") ? fixNote : undefined}>
                        {notInventoried.has(item.package_item_id) && !fix?.fields.has("document_type") ? "Not inventoried yet" : label(item.document_type)}
                      </TableCell>
                      {showVersion && (
                        <TableCell className="whitespace-nowrap" title={superseded ? "A later file with the same name replaces this one. Both are kept." : fix?.fields.has("version_status") ? fixNote : undefined}>
                          {superseded ? "Superseded" : item.version_status === "unknown" ? <span className="text-tertiary">Unknown</span> : label(item.version_status)}
                        </TableCell>
                      )}
                      {showRequired && (
                        <TableCell className="whitespace-nowrap" title={fix?.fields.has("required_for_response") ? fixNote : undefined}>
                          {item.required_for_response ? "Required" : ""}
                        </TableCell>
                      )}
                      {showPages && <TableCell hide="2xl" numeric>{item.page_count ?? <span className="text-tertiary">Not counted</span>}</TableCell>}
                      {showSize && <TableCell hide="2xl" numeric className="whitespace-nowrap">{fileSize(item.size_bytes)}</TableCell>}
                      <TableCell hide="2xl" numeric className={cn(!chunks && "text-tertiary")}>{chunks?.n ?? 0}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <span className="flex items-center justify-between gap-2">
                          {chunks?.first ? (
                            <Citation packageItemId={item.package_item_id} locator={chunks.first}>
                              Show text
                            </Citation>
                          ) : (
                            <span className="text-tertiary">No text</span>
                          )}
                          {canEdit && (
                            <FileCorrection
                              rfpId={rfp_id}
                              save={correctFile}
                              file={{ package_item_id: item.package_item_id, name, document_type: item.document_type, version_status: item.version_status, required_for_response: item.required_for_response }}
                            />
                          )}
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </section>
      </div>
    </div>
  );
}
