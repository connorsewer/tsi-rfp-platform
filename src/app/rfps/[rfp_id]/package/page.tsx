import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { CircleDashed, FolderOpen, Info, Send } from "lucide-react";
import { RunExtraction } from "@/components/extract/run-extraction";
import { ReadTheRfpAgain } from "@/components/extract/read-the-rfp-again";
import { AddFilesDialog } from "@/components/package/add-files-dialog";
import { AddendumCheck } from "@/components/package/addendum-check";
import { FileCorrection } from "@/components/package/file-correction";
import { ReadThisFile } from "@/components/package/read-this-file";
import { fileReadOf } from "@/lib/extract/sources";
import { fileReads } from "@/lib/extract/requirements-view";
import { scanSummary } from "@/lib/ingest/passages/scan-bands";
import { pursueWaitsOnTriage } from "@/lib/ingest/stage-checks";
import { count } from "@/lib/format/count";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { AttestSheet } from "@/components/package/attest-sheet";
import { MissingHandled, MissingUndo } from "@/components/package/suspected-missing";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { EmptyState } from "@/components/tsi/empty-state";
import { Card } from "@/components/tsi/card";
import { StatePill } from "@/components/tsi/state-pill";
import { LINK_INLINE, TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/domain/db";
import { plainMissing } from "@/lib/ingest/missing";
import { packagePage, whatSignetDid } from "@/lib/ingest/package-page";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { me } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { addFiles, attest, checkAddendumAction, correctFile, handleMissingAction, inventory, readFileAction, reopenMissingAction, removeAddedFilesAction, replacesFileAction, takeOffDroppedAction, undoRemoveFilesAction, undoTakeOffAction } from "./actions";
import { rereadAction } from "../requirements/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { WhoCan } from "@/components/shell/who-can";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { Tip } from "@/components/tsi/tip";
import { backgroundKind, isBackground, KEEP_UNREAD, kindLine } from "@/lib/ingest/file-roles";
import { isReplaced, replacedIds } from "@/lib/ingest/replaces-names";
import type { ReplaceCandidate } from "@/components/package/replaces-select";
import { TakeOffDropped } from "@/components/package/take-off-dropped";
import { droppedRows } from "@/lib/extract/not-in-new-version";
import { removedFiles } from "@/lib/domain/package-files";

export const metadata = { title: "Files and checks · Signet" };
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
 * docs/ui/pages/package.md Files. The file table first, then the checks and the attestation; a file's text opens in the evidence panel.
 */
export default async function FilesPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/package">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  // "Note as a gap" on a suspected-missing line: the attestation opens with that name in its known gaps.
  const gapParam = (await searchParams).gap;
  const gap = typeof gapParam === "string" && gapParam.trim() ? gapParam.trim().slice(0, 200) : null;
  const db = getDb();
  const canEdit = await seesRfpEdits(db, rfp_id);

  const page = packagePage(db, rfp_id);
  if (!page) notFound();
  const { items, chunkStats, checklist, attestedBy, missing, changes, addenda, notInventoried, roster, corrected, unread, firstRead, reading, state, pillAgrees, filesSinceAttest, defaults, readsRequirements, readsBefore, fromUnread, markedSinceRead, years } = page;
  // One muted line under a file’s name for the pages read from a scan; a file with none gets no line.
  const scans = new Map(fileReads(db, rfp_id).flatMap((r) => (r.scan ? [[r.package_item_id, r.scan] as const] : [])));
  const nameOf = new Map(items.map((i) => [i.package_item_id, i.original_filename ?? i.normalized_display_name] as const));
  // Another read of the files would collide with one that's running, so no row offers one meanwhile.
  const readingFiles = reading || (["reread", "extraction"] as const).some((k) => isJobLive(latestStepJob(db, rfp_id, k)));
  // D-524: one fact for "replaced", and the files a new one may replace (none replaces them yet).
  const replaced = replacedIds(items);
  const candidate = (i: (typeof items)[number]): ReplaceCandidate => ({ id: i.package_item_id, name: nameOf.get(i.package_item_id)!, background: isBackground(i) });
  const earlier = items.filter((i) => !isReplaced(i, replaced)).map(candidate);
  const addProps = { hasRequirements: !unread, reread: rereadAction, earlier, replace: replacesFileAction, undo: { remove: removeAddedFilesAction, again: undoRemoveFilesAction } };
  // D-524 PR 2: the questions that came only from files no longer read, for one act that takes them off the list.
  // D-652: a file taken off the RFP is not read either, so the questions that stayed after its Undo are offered here too.
  const dropped = canEdit && (fromUnread.size > 0 || removedFiles(db, rfp_id).size > 0) ? droppedRows(db, rfp_id) : [];
  // The attestation is one button; its sheet opens on its own only while a gap is being noted.
  const attestOpen = !!gap;
  // Columns with nothing to say are left out.
  const setByReading = canEdit && items.some((i) => i.requirements_source === null && !corrected.get(i.package_item_id)?.fields.size && !isReplaced(i, replaced) && !isBackground(i));
  const showVersion = items.some((i) => i.version_status !== "unknown" || replaced.has(i.package_item_id));
  const showPages = items.some((i) => i.page_count !== null);
  const showRequired = items.some((i) => i.required_for_response);
  const showSize = items.some((i) => i.size_bytes !== null);
  return (
    <div className="@container">
      <div className="grid items-start gap-card-gap @4xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card
            id="files-h"
            title="Files"
            // The count rides with the title, so a narrow band wraps the acts under both.
            lead={<span className="text-meta font-normal text-muted-foreground tabular-nums">{items.length}</span>}
            actions={
              <>
                {canEdit && items.length > 0 && <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} {...addProps} />}
                {/* A viewer gets neither. The first read says what follows it; after it, the one "Read the RFP again". With no files, neither. */}
                {canEdit &&
                  items.length > 0 &&
                  (firstRead ? (
                    <RunExtraction rfpId={rfp_id} start={inventory} running={reading} label="Read the files" />
                  ) : (
                    <ReadTheRfpAgain rfpId={rfp_id} reread={rereadAction} />
                  ))}
              </>
            }
          >
          <div className="flex flex-col gap-3 px-4 py-3 empty:hidden">
          {canEdit && items.length > 0 && unread && <p className="text-meta text-muted-foreground">After the files, it reads the fields and requirements and writes the decision package.</p>}
          {/* Nikki, 9 Oct: the requirements on file don't match which files are read for them. A hint beside Read the RFP again, not an alert. */}
          {(fromUnread.size > 0 || dropped.length > 0 || markedSinceRead.length > 0) && (
            <div className="grid gap-0.5 text-meta text-pretty text-muted-foreground">
              {/* D-524 PR 2: after a read, what is left from those files has someone's work on it, so the line names the questions and offers the act. */}
              {dropped.length > 0 ? (
                <div className="grid justify-items-start gap-1.5">
                  <p>
                    {dropped.length === 1 ? "1 question" : `${dropped.length} questions`} on <TextLink inline href={`/rfps/${rfp_id}/requirements`}>Requirements</TextLink> {dropped.length === 1 ? "comes" : "come"} only from files that Signet no longer reads.
                  </p>
                  <TakeOffDropped rfpId={rfp_id} actorId={signed.actorId} rows={dropped} act={takeOffDroppedAction} undo={undoTakeOffAction} />
                </div>
              ) : [...fromUnread].map(([id, n]) => (
                <p key={id}>
                  {n === 1 ? "1 requirement" : `${n} requirements`} on <TextLink inline href={`/rfps/${rfp_id}/requirements`}>Requirements</TextLink> came from {nameOf.get(id)}, which is no longer read for requirements.{" "}
                  {canEdit ? "Read the RFP again to take out the ones nobody has worked on." : "A writer can read the RFP again to take them out."}
                </p>
              ))}
              {markedSinceRead.map((id) => (
                <p key={id}>
                  {nameOf.get(id)} is marked Read but has not been read yet. {canEdit ? "Read the RFP again to read it in." : "A writer can read the RFP again to read it in."}
                </p>
              ))}
            </div>
          )}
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
                    and {changes.since_inventory.length === 1 ? "is not" : "are not"} typed yet: {fileList(changes.since_inventory)}. Read the files.
                  </p>
                )}
                {changes.since_attestation.length > 0 && attestedBy && (
                  <p className={changes.since_inventory.length > 0 ? "text-muted-foreground" : undefined}>
                    {actorName(attestedBy.by, roster)} attested the package on {formatDateTime(attestedBy.at)}, before{" "}
                    {changes.since_attestation.length === 1 ? "one file" : `${changes.since_attestation.length} files`} arrived
                    {changes.since_inventory.length > 0 ? "" : `: ${fileList(changes.since_attestation)}`}. Confirm the Triage checks again once you have checked{" "}
                    {changes.since_attestation.length === 1 ? "it" : "them"}.
                  </p>
                )}
              </div>
            </div>
          )}
          <AddendumCheck impacts={addenda} check={checkAddendumAction.bind(null, rfp_id)} />
          {items.length === 0 && (
            // DESIGN.md Empty states: one sentence and its act, inside the state rather than up in the heading.
            <EmptyState icon={FolderOpen}
              variant="panel"
              title={canEdit ? "No files yet. Add the RFP's files to start Triage." : "No files yet. A writer adds the RFP's files."}
              action={canEdit ? <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} {...addProps} /> : undefined}
            />
          )}
          </div>
          {items.length > 0 && (
            <Table
              inset="card"
              aria-label="Package files"
              // Item 4 S1, D-581: one line for the whole list, never one per file, in the norm line over the rows.
              norms={setByReading ? [{ column: "Type", usual: "Signet's read", say: "Signet set each file's type. The pencil changes it." }] : undefined}
            >
              <TableHeader>
                <TableRow>
                  {/* A share of a narrow pane, so the name shows past its first word beside Requirements and Show text. */}
                  <TableHead className="w-[45%] @2xl:w-auto">File</TableHead>
                  <TableHead hide="xl">Type</TableHead>
                  {showVersion && <TableHead hide="xl">Version</TableHead>}
                  {showRequired && <TableHead hide="xl">Required</TableHead>}
                  <TableHead hide="xl">What Signet did</TableHead>
                  {showPages && (
                    <TableHead hide="2xl" numeric>
                      Pages
                    </TableHead>
                  )}
                  {showSize && (
                    <TableHead hide="4xl" numeric>
                      Size
                    </TableHead>
                  )}
                  {/* Size and this drop first when the card is narrower than every column: they say the least. */}
                  <TableHead hide="4xl" numeric>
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
                  const scan = scans.get(item.package_item_id);
                  const superseded = isReplaced(item, replaced);
                  const newer = changes.superseded_by.get(item.package_item_id);
                  const kind = backgroundKind(item);
                  const fix = corrected.get(item.package_item_id);
                  // Hidden, not greyed, while a read of the files runs: the act refuses a second one anyway.
                  const readKind = canEdit && !readingFiles ? fileReadOf(db, rfp_id, item.package_item_id, items, readsBefore).kind : undefined;
                  const fixNote = fix ? `Corrected by ${actorName(fix.by, roster)}` : undefined;
                  const did = whatSignetDid(item, page);
                  return (
                    <TableRow key={item.package_item_id} className={cn(superseded && "text-muted-foreground")}>
                      <TableCell className="max-w-0 font-medium @2xl:max-w-[320px]">
                        <div className="truncate" title={item.checksum ? `${name}\nsha256 ${item.checksum}` : name}>{name}</div>
                        {/* A narrow pane gives the name the room, and says what Signet did under it. */}
                        <div className="truncate text-meta font-normal text-muted-foreground @xl:hidden">{did}</div>
                        {/* D-524: the newer copy's name in the row itself, not only in a tip a phone can't hover. */}
                        {newer && <div className="text-meta font-normal whitespace-normal [overflow-wrap:anywhere]">Replaced by “{nameOf.get(newer)}”</div>}
                        {scan && <div className="truncate text-meta font-normal text-muted-foreground" title={scan.reading ? undefined : scanSummary(scan)}>{scan.reading ? `Reading ${count(scan.pending || scan.pictures + scan.layers + scan.not_read.length, "scanned page")}` : scanSummary(scan, "short")}</div>}
                      </TableCell>
                      <Tip plain text={fix?.fields.has("document_type") ? fixNote : undefined}><TableCell hide="xl" className={cn("whitespace-nowrap", notInventoried.has(item.package_item_id) && !fix?.fields.has("document_type") && "text-tertiary")}>
                        {kind ? "Background" : notInventoried.has(item.package_item_id) && !fix?.fields.has("document_type") ? "Not inventoried yet" : label(item.document_type === "reference" ? "background" : item.document_type)}
                      </TableCell></Tip>
                      {showVersion && (
                        <Tip plain text={superseded ? undefined : fix?.fields.has("version_status") ? fixNote : undefined}><TableCell hide="xl" className="whitespace-nowrap">
                          {superseded ? "Replaced" : kind === KEEP_UNREAD ? "" : kind ? kindLine(kind, years.get(item.package_item_id)) : item.version_status === "unknown" ? <span className="text-tertiary">Unknown</span> : label(item.version_status)}
                        </TableCell></Tip>
                      )}
                      {showRequired && (
                        <Tip plain text={fix?.fields.has("required_for_response") ? fixNote : undefined}><TableCell hide="xl" className="whitespace-nowrap">
                          {item.required_for_response ? "Required" : ""}
                        </TableCell></Tip>
                      )}
                      <TableCell hide="xl" className={cn("whitespace-nowrap", did !== "Read and listed" && "text-muted-foreground")}>{did}</TableCell>
                      {showPages && <TableCell hide="2xl" numeric>{item.page_count ?? <span className="text-tertiary">Not counted</span>}</TableCell>}
                      {showSize && <TableCell hide="4xl" numeric className="whitespace-nowrap">{fileSize(item.size_bytes)}</TableCell>}
                      <TableCell hide="4xl" numeric className={cn(!chunks && "text-tertiary")}>{chunks?.n ?? 0}</TableCell>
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
                            <span className="flex items-center gap-1">
                              {readKind && <ReadThisFile rfpId={rfp_id} packageItemId={item.package_item_id} name={name} kind={readKind} read={readFileAction} />}
                              {/* D-270: the file sent whole to an expert, read for requirements or not; the dialog lives on Requirements. */}
                              {!superseded && (
                                <Tip text="Send to an expert…">
                                  <Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label={`Send ${name} to an expert…`} render={<Link href={`/rfps/${rfp_id}/requirements?send=file:${item.package_item_id}`} />} nativeButton={false}>
                                    <Send aria-hidden />
                                  </Button>
                                </Tip>
                              )}
                              <FileCorrection
                                rfpId={rfp_id}
                                save={correctFile}
                                actorId={signed.actorId}
                                hasRequirements={!unread}
                                file={{
                                  package_item_id: item.package_item_id,
                                  name,
                                  document_type: item.document_type,
                                  version_status: item.version_status,
                                  required_for_response: item.required_for_response,
                                  requirements_source: item.requirements_source,
                                  reads_requirements: readsRequirements.has(item.package_item_id),
                                  round: years.get(item.package_item_id) ?? null,
                                  by_signet: item.requirements_source === null && !corrected.get(item.package_item_id)?.fields.size,
                                }}
                                replaces={{
                                  value: item.supersedes_package_item_id,
                                  // The file it replaces now is replaced (by this one), so it is offered too.
                                  candidates: items.filter((i) => !isReplaced(i, replaced) || i.package_item_id === item.supersedes_package_item_id).map(candidate),
                                  save: replacesFileAction,
                                }}
                              />
                            </span>
                          )}
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Card>
        <aside className="flex min-w-0 flex-col gap-card-gap">
          <Card id="complete-h" title="Triage checks" bodyClassName="flex flex-col gap-3 p-4">
            {pillAgrees && (
              <div className="flex flex-wrap items-center gap-2">
                <StatePill state={state} done={state === "complete_attested"}>{state === "complete_attested" ? "Attested" : undefined}</StatePill>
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
                          <TextLink inline href={checklist.portal_url} target="_blank" rel="noopener noreferrer">
                            {checklist.portal_name || checklist.portal_url}
                          </TextLink>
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
                Not confirmed yet. Record what {defaults.portal ? "the portal held" : "the buyer sent"} when the files were pulled{pursueWaitsOnTriage(db, rfp_id) ? "; a pursue decision waits on it" : ""}.
              </p>
            )}
            {!canEdit ? (
              <WhoCan action="app/rfps/[rfp_id]/package/actions.ts confirmChecks" act="confirm the Triage checks" />
            ) : items.length === 0 ? (
              // Nothing to check until the files are in; a line, never a disabled button.
              <p className="text-table text-muted-foreground">Add the RFP&rsquo;s files first, then confirm the Triage checks here.</p>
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
                  label={attestedBy ? "Confirm checks again" : "Confirm checks"}
                  description={
                    !attestedBy
                      ? defaults.portal
                        ? "The portal, its downloadable files, and any gaps or blockers."
                        : "The downloadable files, and any gaps or blockers."
                      : gap
                        ? `Adds "${gap}" to the known gaps. The earlier record is kept.`
                        : filesSinceAttest > 0
                          ? "Files arrived after the checks were last confirmed. This starts from the last record, and earlier records are kept."
                          : "This starts from the last record. Each confirmation is saved as a new record, and earlier records are kept."
                  }
                />
              </div>
            )}
          </Card>

          {(missing.open.length > 0 || missing.handled.length > 0) && (
            <Card id="missing-h" title="Suspected missing" meta={missing.open.length} bodyClassName="flex flex-col gap-2 p-4">
              {missing.open.length === 0 && <p className="text-table text-muted-foreground">Every item is handled.</p>}
              <ul className="flex flex-col gap-1.5 text-table">
                {missing.open.map((name) => {
                  const plain = plainMissing(name);
                  const said = plain?.line ?? name;
                  const noted = !!checklist?.known_gaps.some((g) => [name, said].some((n) => g.toLowerCase().includes(n.toLowerCase())));
                  return (
                    <li key={name} className="flex items-start gap-2 text-pretty">
                      <CircleDashed aria-hidden className="mt-0.5 size-3.5 shrink-0 text-tertiary" />
                      <span className="min-w-0 flex-1">
                        {said}
                        {plain && (
                          <span className="block text-meta text-muted-foreground">
                            {plain.look}{" "}
                            <details className="inline">
                              <summary className={cn(LINK_INLINE, "inline cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>Details</summary>
                              <span className="block">The reader noted: {name}</span>
                            </details>
                          </span>
                        )}
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-meta">
                          <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} defaultNote={said} asLink {...addProps} />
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
            </Card>
          )}
        </aside>

      </div>
    </div>
  );
}
