import { asc, eq } from "drizzle-orm";
import { CircleDashed, Info } from "lucide-react";
import { RunExtraction } from "@/components/extract/run-extraction";
import { ReadTheRfpAgain } from "@/components/extract/read-the-rfp-again";
import { AddFilesDialog } from "@/components/package/add-files-dialog";
import { AddendumCheck } from "@/components/package/addendum-check";
import { FileCorrection } from "@/components/package/file-correction";
import { AttestSheet } from "@/components/package/attest-sheet";
import { MissingHandled, MissingUndo } from "@/components/package/suspected-missing";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { EmptyState } from "@/components/tsi/empty-state";
import { SectionHeading } from "@/components/tsi/page-header";
import { StatePill } from "@/components/tsi/state-pill";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/domain/db";
import { document_chunks, package_items, people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { packageChanges } from "@/lib/ingest/add-files";
import { corrections } from "@/lib/ingest/corrections";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { missingState, plainMissing } from "@/lib/ingest/missing";
import { lastTriageEvent, latestChecklist, triageDefaults } from "@/lib/ingest/stage-checks";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { me } from "@/lib/shell/me";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { addFiles, attest, checkAddendumAction, correctFile, handleMissingAction, inventory, reopenMissingAction } from "./actions";
import { rereadAction } from "../requirements/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Files and checks · TSI RFX" };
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
  await showViewerTimes();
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
  const checklist = latestChecklist(db, rfp_id);
  // D-151: the Triage attestation, not a later stage's check, is who attested the package. Audit RF-04:
  // an older or seeded attestation with no checklist row still says who attested and when.
  const triage = lastTriageEvent(db, rfp_id);
  const attestedBy = triage ? { by: triage.actor_id, at: triage.event_at } : checklist?.attested_by && checklist.attested_at ? { by: checklist.attested_by, at: checklist.attested_at } : null;
  const missing = missingState(db, rfp_id);
  const changes = packageChanges(db, rfp_id);
  const addenda = addendaToCheck(db, rfp_id);
  const notInventoried = new Set(changes.since_inventory.map((f) => f.package_item_id));
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  // AE-2: what a person corrected on a file, which the inventory leaves alone when it runs again.
  const corrected = corrections(db, rfp_id);
  const canEdit = signed.role !== "viewer";
  // A5-05: until requirements are read, or while files wait to be typed, the act is the first read.
  const unread = !db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get();
  const firstRead = unread || changes.since_inventory.length > 0;

  const state = rfp?.state ?? "not_started";
  // Audit D-04: one status line that agrees with the record. The stored state can say attested
  // with no attestation on file (seeded or older data); the record wins, and the pill is left out.
  const pillAgrees = !!attestedBy || state !== "complete_attested";
  const filesSinceAttest = attestedBy ? changes.since_attestation.length : 0;
  // The attestation is one button; its sheet opens on its own only while a gap is being noted.
  const attestOpen = !!gap;
  const defaults = triageDefaults(db, rfp_id);
  // Columns with nothing to say are left out.
  const showVersion = items.some((i) => i.version_status !== "unknown" || changes.superseded_by.has(i.package_item_id));
  const showPages = items.some((i) => i.page_count !== null);
  const showRequired = items.some((i) => i.required_for_response);
  const showSize = items.some((i) => i.size_bytes !== null);
  return (
    <div className="@container">
      <div className="grid gap-8 @4xl:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="complete-h" className="flex flex-col gap-3">
            <SectionHeading id="complete-h" title="Triage checks" />
            {pillAgrees && (
              <div className="flex flex-wrap items-center gap-2">
                <StatePill state={state} done={state === "complete_attested"} />
              </div>
            )}
            {attestedBy ? (
              <div className="flex flex-col gap-0.5 text-table">
                <p>
                  Attested by <b className="font-semibold">{actorName(attestedBy.by, roster)}</b> on {formatDateTime(attestedBy.at)}
                  {filesSinceAttest > 0 && `, before ${filesSinceAttest === 1 ? "one file" : `${filesSinceAttest} files`} arrived`}
                </p>
                {checklist && (
                  <>
                    {defaults.portal && (checklist.portal_name || checklist.portal_url) && (
                      <p className="text-muted-foreground">
                        Portal:{" "}
                        {checklist.portal_url ? (
                          <a href={checklist.portal_url} target="_blank" rel="noreferrer" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
                            {checklist.portal_name || checklist.portal_url}
                          </a>
                        ) : (
                          checklist.portal_name
                        )}
                      </p>
                    )}
                    {checklist.known_gaps.length > 0 && <p className="text-muted-foreground">Known gaps: {checklist.known_gaps.join("; ")}</p>}
                    {checklist.access_blockers.length > 0 && <p className="text-muted-foreground">Access blockers: {checklist.access_blockers.join("; ")}</p>}
                    {checklist.known_gaps.length === 0 && checklist.access_blockers.length === 0 && <p className="text-muted-foreground">No gaps or access blockers recorded.</p>}
                  </>
                )}
              </div>
            ) : (
              <p className="text-table text-pretty text-muted-foreground">
                Not confirmed yet. Record what {defaults.portal ? "the portal held" : "the buyer sent"} when the files were pulled; a pursue decision waits on it.
              </p>
            )}
            {items.length === 0 ? (
              // A5-14: nothing to check until the files are in.
              <div className="flex flex-col items-start gap-1.5">
                <Button type="button" size="sm" disabled aria-describedby="attest-wait">
                  Confirm Triage checks
                </Button>
                <p id="attest-wait" className="text-meta text-muted-foreground">
                  Add the RFP&rsquo;s files first.
                </p>
              </div>
            ) : (
              <div>
                <AttestSheet
                  key={gap ?? "attest"}
                  rfpId={rfp_id}
                  actorId={signed.actorId}
                  defaults={defaults}
                  gap={gap}
                  submit={attest}
                  defaultOpen={attestOpen}
                  primary={!attestedBy || filesSinceAttest > 0}
                  title={attestedBy ? "Confirm Triage checks again" : "Confirm Triage checks"}
                  description={
                    !attestedBy
                      ? defaults.portal
                        ? "The portal, its downloadable files, and any gaps or blockers."
                        : "The downloadable files, and any gaps or blockers."
                      : gap
                        ? `Adds "${gap}" to the known gaps. The earlier record is kept.`
                        : filesSinceAttest > 0
                          ? "Files arrived after the last attestation. Starts from the last record; the earlier ones are kept."
                          : "Starts from the last record. A new attestation is a new row; the earlier ones are kept."
                  }
                />
              </div>
            )}
          </section>

          {(missing.open.length > 0 || missing.handled.length > 0) && (
            <section aria-labelledby="missing-h" className="flex flex-col gap-2 border-t border-border pt-5">
              <SectionHeading id="missing-h" as="h3" title="Suspected missing" meta={missing.open.length} />
              {missing.open.length === 0 && <p className="text-table text-muted-foreground">Every item is handled.</p>}
              <ul className="flex flex-col gap-1.5 text-table">
                {missing.open.map((name) => {
                  const plain = plainMissing(name);
                  const said = plain?.line ?? name;
                  const noted = !!checklist?.known_gaps.some((g) => [name, said].some((n) => g.toLowerCase().includes(n.toLowerCase())));
                  return (
                    <li key={name} className="flex items-start gap-2 text-pretty">
                      <CircleDashed aria-hidden className="mt-0.5 size-3.5 shrink-0 text-gov-unverified" />
                      <span className="min-w-0 flex-1">
                        {said}
                        {plain && (
                          <span className="block text-meta text-muted-foreground">
                            {plain.look}{" "}
                            <details className="inline">
                              <summary className="inline cursor-pointer list-none rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring [&::-webkit-details-marker]:hidden">Details</summary>
                              <span className="block">The reader noted: {name}</span>
                            </details>
                          </span>
                        )}
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-meta">
                          <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} defaultNote={said} asLink />
                          {noted ? <span className="text-muted-foreground">Noted as a gap</span> : <TextLink href={`?gap=${encodeURIComponent(said)}`}>Note as a gap</TextLink>}
                          {canEdit && <MissingHandled rfpId={rfp_id} item={name} handle={handleMissingAction} />}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {missing.handled.length > 0 && (
                <details className="group/handled text-meta">
                  <summary className="w-fit cursor-pointer rounded-xs text-muted-foreground underline-offset-2 outline-none select-none hover:underline focus-visible:focus-ring">
                    <span className="group-open/handled:hidden">Show {missing.handled.length} handled</span>
                    <span className="hidden group-open/handled:inline">Hide handled</span>
                  </summary>
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {missing.handled.map((h) => (
                      <li key={h.item} className="text-pretty text-muted-foreground">
                        <span className="text-table">{plainMissing(h.item)?.line ?? h.item}</span>
                        <span className="block">
                          Handled by {actorName(h.by, roster)}, {formatDateTime(h.at)}
                          {h.note ? `: ${h.note}` : "."}{" "}
                          {canEdit && <MissingUndo rfpId={rfp_id} item={h.item} reopen={reopenMissingAction} />}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}
        </aside>

        <section aria-labelledby="files-h" className="order-first flex min-w-0 flex-col gap-3 @4xl:order-none">
          <SectionHeading
            id="files-h"
            title="Files"
            meta={items.length}
            actions={
              <>
                {canEdit && <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} />}
                {/* A5-26: a viewer gets neither. A5-05, A5-14: the first read says what follows it; after it, the one "Read the RFP again". With no files, neither. */}
                {canEdit &&
                  items.length > 0 &&
                  (firstRead ? (
                    <RunExtraction rfpId={rfp_id} start={inventory} running={isJobLive(latestStepJob(db, rfp_id, "inventory"))} label="Read the files" />
                  ) : (
                    <ReadTheRfpAgain rfpId={rfp_id} reread={rereadAction} />
                  ))}
              </>
            }
          />
          {canEdit && items.length > 0 && unread && <p className="-mt-1 text-meta text-muted-foreground">After the files, it reads the fields and requirements and writes the decision package.</p>}
          {(changes.since_inventory.length > 0 || (changes.since_attestation.length > 0 && attestedBy)) && (
            <div role="status" className="flex items-start gap-2 rounded-sm bg-surface-subtle px-3 py-2 text-table">
              <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <div className="grid gap-1 text-pretty">
                {changes.since_inventory.length > 0 && (
                  <p>
                    <b className="font-semibold">
                      {changes.since_inventory.length === 1 ? "One file arrived" : `${changes.since_inventory.length} files arrived`}{" "}
                      {changes.inventory_ran ? "after the last inventory" : "after the RFP was created"}
                    </b>{" "}
                    and {changes.since_inventory.length === 1 ? "isn't" : "aren't"} typed yet: {fileList(changes.since_inventory)}. Read the files.
                  </p>
                )}
                {changes.since_attestation.length > 0 && attestedBy && (
                  <p className={changes.since_inventory.length > 0 ? "text-muted-foreground" : undefined}>
                    {actorName(attestedBy.by, roster)} attested the package on {formatDateTime(attestedBy.at)}, before{" "}
                    {changes.since_attestation.length === 1 ? "one file" : `${changes.since_attestation.length} files`} arrived
                    {changes.since_inventory.length > 0 ? "" : `: ${fileList(changes.since_attestation)}`}. Confirm the Triage checks again once you&rsquo;ve checked{" "}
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
