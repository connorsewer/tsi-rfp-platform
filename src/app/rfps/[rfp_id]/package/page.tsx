import { and, asc, desc, eq } from "drizzle-orm";
import { CircleDashed, Info } from "lucide-react";
import Link from "next/link";
import { RunExtraction } from "@/components/extract/run-extraction";
import { AddFilesDialog } from "@/components/package/add-files-dialog";
import { AddendumCheck } from "@/components/package/addendum-check";
import { AttestForm, type ChecklistDefaults } from "@/components/package/attest-form";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { StatePill } from "@/components/tsi/state-pill";
import { getDb } from "@/lib/domain/db";
import { document_chunks, extracted_fields, package_items, people, portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { packageChanges } from "@/lib/ingest/add-files";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { canStartExtraction } from "@/lib/ingest/portal-checklist";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { addFiles, attest, checkAddendumAction, inventory } from "./actions";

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

const TH = "sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "h-(--row-h) border-b border-border px-(--cell-px) whitespace-nowrap";

/**
 * docs/ui/pages/package.md Files (WO-UI-23). Completeness and the attestation on the left,
 * the file table on the right; a file's text opens in the evidence panel.
 */
export default async function FilesPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/package">) {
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

  const state = rfp?.state ?? "not_started";
  const extractionOpen = canStartExtraction(db, rfp_id);
  const extracted = !!db.select({ id: extracted_fields.extracted_field_id }).from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).limit(1).get();
  // Audit D-04: one status line that agrees with the record. The stored state can say attested
  // with no attestation on file (seeded or older data); the record wins, and the pill is left out.
  const pillAgrees = !!checklist || state !== "complete_attested";
  const extractionLine = extracted ? null : extractionOpen ? "Extraction can start." : "Extraction starts after a person attests the package.";
  const filesSinceAttest = checklist ? changes.since_attestation.length : 0;
  // The attestation form stays folded once there's a record, until files arrive after it or a gap is being noted.
  const attestOpen = !checklist || filesSinceAttest > 0 || !!gap;
  // Columns with nothing to say are left out.
  const showVersion = items.some((i) => i.version_status !== "unknown" || changes.superseded_by.has(i.package_item_id));
  const showPages = items.some((i) => i.page_count !== null);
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
      <div className="grid gap-6 @min-[1000px]:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="flex min-w-0 flex-col gap-5">
          <section aria-labelledby="complete-h" className="flex flex-col gap-2">
            <h2 id="complete-h" className="text-[13px] font-semibold">
              Completeness
            </h2>
            {(pillAgrees || extractionLine) && (
              <div className="flex flex-wrap items-center gap-2">
                {pillAgrees && <StatePill state={state} done={state === "complete_attested"} />}
                {extractionLine && <span className="text-[13px] text-muted-foreground">{extractionLine}</span>}
              </div>
            )}
            {checklist ? (
              <div className="rounded-sm bg-surface-subtle px-3 py-2 text-[13px]">
                <p>
                  Attested by <b className="font-medium">{actorName(checklist.attested_by, roster)}</b> on {formatDateTime(checklist.attested_at)}
                  {filesSinceAttest > 0 && `, before ${filesSinceAttest === 1 ? "one file" : `${filesSinceAttest} files`} arrived`}
                </p>
                {checklist.known_gaps.length > 0 && <p className="text-muted-foreground">Known gaps: {checklist.known_gaps.join("; ")}</p>}
                {checklist.access_blockers.length > 0 && <p className="text-muted-foreground">Access blockers: {checklist.access_blockers.join("; ")}</p>}
                {checklist.known_gaps.length === 0 && checklist.access_blockers.length === 0 && <p className="text-muted-foreground">No gaps and no access blockers were recorded.</p>}
              </div>
            ) : (
              <p className="text-[13px] text-muted-foreground">Nobody has attested this package yet.</p>
            )}
          </section>

          {suspectedMissing.length > 0 && (
            <section aria-labelledby="missing-h" className="flex flex-col gap-1.5">
              <h2 id="missing-h" className="text-[13px] font-semibold">
                The inventory suspects these are missing
              </h2>
              <ul className="flex flex-col gap-1 text-[13px]">
                {suspectedMissing.map((name) => {
                  const noted = !!checklist?.known_gaps.some((g) => g.toLowerCase().includes(name.toLowerCase()));
                  return (
                    <li key={name} className="flex items-start gap-2 text-pretty">
                      <CircleDashed aria-hidden className="mt-0.5 size-3.5 shrink-0 text-gov-unverified" />
                      <span className="min-w-0 flex-1">
                        {name}
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs">
                          <AddFilesDialog rfpId={rfp_id} actorId={DEMO_ACTOR_ID} submit={addFiles} defaultNote={name} asLink />
                          {noted ? (
                            <span className="text-muted-foreground">Noted as a gap</span>
                          ) : (
                            <Link href={`?gap=${encodeURIComponent(name)}#attest-h`} className="text-link underline-offset-2 hover:underline">
                              Note as a gap
                            </Link>
                          )}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <details open={attestOpen} className="group flex flex-col gap-3 border-t border-border pt-4">
            <summary className="cursor-pointer list-none rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
              <h2 id="attest-h" className="text-[13px] font-semibold">
                {checklist ? "Attest again" : "Attest the package"}
                {checklist && <span className="ml-1.5 font-normal text-link group-open:hidden">Show</span>}
              </h2>
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
                {!checklist
                  ? "Nine checks, the gaps you know about and the blockers you hit. The attestation is what unlocks extraction."
                  : gap
                    ? `Adds "${gap}" to the known gaps. Check the rest and attest; the earlier record is kept.`
                    : filesSinceAttest > 0
                      ? "Files arrived after the last attestation. Starts from the last record; the earlier ones are kept."
                      : "Starts from the last record. A new attestation is a new row; the earlier ones are kept."}
              </p>
            </summary>
            <div className="mt-3">
              <AttestForm key={gap ?? "attest"} rfpId={rfp_id} actorId={DEMO_ACTOR_ID} defaults={defaults} submit={attest} />
            </div>
          </details>
        </aside>

        <section aria-labelledby="files-h" className="order-first flex min-w-0 flex-col gap-2 @min-[1000px]:order-none">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="files-h" className="text-[13px] font-semibold">
              Files <span className="font-normal text-tertiary tabular-nums">{items.length}</span>
            </h2>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <AddFilesDialog rfpId={rfp_id} actorId={DEMO_ACTOR_ID} submit={addFiles} />
              <RunExtraction rfpId={rfp_id} start={inventory} running={isJobLive(latestStepJob(db, rfp_id, "inventory"))} label={items.length ? "Run inventory again" : "Run inventory"} />
            </div>
          </div>
          {(changes.since_inventory.length > 0 || (changes.since_attestation.length > 0 && checklist)) && (
            <div role="status" className="flex items-start gap-2 rounded-sm bg-surface-subtle px-3 py-2 text-[13px]">
              <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <div className="grid gap-1 text-pretty">
                {changes.since_inventory.length > 0 && (
                  <p>
                    <b className="font-medium">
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
            <p className="rounded-md border border-border bg-surface px-4 py-8 text-[13px] text-muted-foreground">
              No files yet. Load the demo packages from{" "}
              <Link href="/settings#demo-data" className="text-link underline underline-offset-2">
                Settings
              </Link>
              , convert an intake item that carries files, or use Add files.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border bg-surface">
              <table className="w-full min-w-[720px] border-separate border-spacing-0 text-[13px] leading-[18px]" aria-label="Package files">
                <thead>
                  <tr>
                    <th scope="col" className={cn(TH, "text-left")}>
                      File
                    </th>
                    <th scope="col" className={cn(TH, "text-left")}>
                      Type
                    </th>
                    {showVersion && (
                      <th scope="col" className={cn(TH, "text-left")}>
                        Version
                      </th>
                    )}
                    <th scope="col" className={cn(TH, "text-left")}>
                      Required
                    </th>
                    {showPages && (
                      <th scope="col" className={cn(TH, "text-right")}>
                        Pages
                      </th>
                    )}
                    {showSize && (
                      <th scope="col" className={cn(TH, "text-right")}>
                        Size
                      </th>
                    )}
                    <th scope="col" className={cn(TH, "text-right")}>
                      Chunks
                    </th>
                    <th scope="col" className={cn(TH, "text-left")}>
                      <span className="sr-only">Text</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const chunks = chunkStats.get(item.package_item_id);
                    const name = item.original_filename ?? item.normalized_display_name;
                    const superseded = changes.superseded_by.has(item.package_item_id);
                    return (
                      <tr key={item.package_item_id} className={cn("hover:bg-surface-hover", superseded && "text-muted-foreground")}>
                        <td className={cn(TD, "max-w-[320px] truncate font-medium")} title={item.checksum ? `${name}\nsha256 ${item.checksum}` : name}>
                          {name}
                        </td>
                        <td className={cn(TD, notInventoried.has(item.package_item_id) && "text-tertiary")}>
                          {notInventoried.has(item.package_item_id) ? "Not inventoried yet" : label(item.document_type)}
                        </td>
                        {showVersion && (
                          <td className={TD} title={superseded ? "A later file with the same name replaces this one. Both are kept." : undefined}>
                            {superseded ? "Superseded" : item.version_status === "unknown" ? <span className="text-tertiary">Not stated</span> : label(item.version_status)}
                          </td>
                        )}
                        <td className={cn(TD, !item.required_for_response && "text-muted-foreground")}>{item.required_for_response ? "Yes" : "No"}</td>
                        {showPages && <td className={cn(TD, "text-right tabular-nums")}>{item.page_count ?? <span className="text-tertiary">—</span>}</td>}
                        {showSize && <td className={cn(TD, "text-right tabular-nums")}>{fileSize(item.size_bytes)}</td>}
                        <td className={cn(TD, "text-right tabular-nums", !chunks && "text-tertiary")}>{chunks?.n ?? 0}</td>
                        <td className={TD}>
                          {chunks?.first ? (
                            <Citation packageItemId={item.package_item_id} locator={chunks.first}>
                              Show text
                            </Citation>
                          ) : (
                            <span className="text-tertiary">No text</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
