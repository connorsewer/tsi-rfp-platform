import { Fragment } from "react";
import Link from "next/link";
import { asc, desc, eq, and } from "drizzle-orm";
import { GovernanceChip, type Verdict } from "@/components/rfp/chips";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { RunExtraction } from "@/components/extract/run-extraction";
import { AttestForm, type ChecklistDefaults } from "@/components/package/attest-form";
import { LocatorFocus } from "@/components/package/locator-focus";
import { getDb } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { canStartExtraction } from "@/lib/ingest/portal-checklist";
import { PORTAL_CHECK_LABELS } from "@/lib/ingest/portal-checklist-form";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { attest, inventory } from "./actions";

export const metadata = { title: "Package · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";
const CHUNK_CHARS = 400;

/** Amber is "a person knows what is missing"; red is "nobody has looked". */
const COMPLETENESS_VERDICT: Record<string, Verdict> = {
  complete_attested: "green",
  incomplete_known: "amber",
  blocked_access: "amber",
  incomplete_unknown: "red",
  not_started: "red",
};

function fileSize(bytes: number | null): string {
  if (bytes === null) return "—";
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export default async function PackagePage({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();

  const rfp = await db
    .select({ package_completeness_state: rfp_opportunities.package_completeness_state })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();

  const items = await db
    .select()
    .from(package_items)
    .where(eq(package_items.rfp_id, rfp_id))
    .orderBy(asc(package_items.original_filename))
    .all();

  const chunks = await db
    .select({ package_item_id: document_chunks.package_item_id, locator_value: document_chunks.locator_value, text: document_chunks.text })
    .from(document_chunks)
    .where(eq(document_chunks.rfp_id, rfp_id))
    .orderBy(asc(document_chunks.package_item_id), asc(document_chunks.ordinal))
    .all();
  const chunksByItem = Map.groupBy(chunks, (c) => c.package_item_id);

  const checklist = await db
    .select()
    .from(portal_checklists)
    .where(eq(portal_checklists.rfp_id, rfp_id))
    .orderBy(desc(portal_checklists.attested_at))
    .get();

  const lastInventory = await db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package.inventory_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const suspectedMissing = (lastInventory?.metadata.suspected_missing as string[] | undefined) ?? [];

  const state = rfp?.package_completeness_state ?? "not_started";
  const extractionOpen = canStartExtraction(db, rfp_id);

  const defaults: ChecklistDefaults | null = checklist
    ? {
        portal_name: checklist.portal_name,
        portal_url: checklist.portal_url,
        checks: Object.fromEntries(PORTAL_CHECK_LABELS.map(([key]) => [key, checklist[key]])),
        package_complete: checklist.package_complete,
        known_gaps: checklist.known_gaps,
        access_blockers: checklist.access_blockers,
      }
    : null;

  return (
    <>
      <LocatorFocus />
      <PageHeader
        title="Package"
        lede="Every file as it arrived, under the name it arrived with. The portal checklist is what says the package is complete, and extraction stays locked until a person signs it."
        actions={
          /* Same button as extraction; the action differs, the shape does not. */
          <RunExtraction rfpId={rfp_id} start={inventory} running={false} label={items.length ? "Run inventory again" : "Run inventory"} />
        }
      />

      <Panel className="mb-4 p-6">
        <h2 className="text-base font-semibold">Package completeness</h2>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <GovernanceChip verdict={COMPLETENESS_VERDICT[state] ?? "amber"}>{label(state)}</GovernanceChip>
          <p className="text-sm text-muted-foreground">
            {extractionOpen ? "Extraction can start." : "Extraction is blocked until a person attests the package."}
          </p>
        </div>
        <p className="mt-3 max-w-2xl text-pretty text-sm">
          {checklist ? (
            <>
              Attested by {checklist.attested_by ?? "nobody"} on {formatDateTime(checklist.attested_at)}.{" "}
              {checklist.known_gaps.length > 0 && <>Known gaps: {checklist.known_gaps.join("; ")}. </>}
              {checklist.access_blockers.length > 0 && <>Access blockers: {checklist.access_blockers.join("; ")}.</>}
              {checklist.known_gaps.length === 0 && checklist.access_blockers.length === 0 && <>No gaps and no access blockers were recorded.</>}
            </>
          ) : (
            "Nobody has attested this package. Extraction stays locked until someone does."
          )}
        </p>
      </Panel>

      <Panel className="mb-4 overflow-x-auto" scrollLabel="Package inventory table">
        {items.length === 0 ? (
          <EmptyState
            title="No files yet"
            body="Load the demo packages from Settings, or convert an intake event that carries files."
            action={
              <Link href="/settings" className="text-accent-strong underline decoration-accent-strong/40 underline-offset-2 hover:decoration-accent-strong">
                Open Settings
              </Link>
            }
          />
        ) : (
          <table className="w-full min-w-[1100px] border-collapse">
            <caption className="sr-only">Package files with document type, version status and extracted text</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Original filename</th>
                <th scope="col" className={TH}>Document type</th>
                <th scope="col" className={TH}>Version</th>
                <th scope="col" className={TH}>Required</th>
                <th scope="col" className={TH}>Pages</th>
                <th scope="col" className={TH}>Size</th>
                <th scope="col" className={TH}>Text extracted</th>
                <th scope="col" className={TH}>Source</th>
                <th scope="col" className={TH}>Checksum</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const itemChunks = chunksByItem.get(item.package_item_id) ?? [];
                return (
                  <Fragment key={item.package_item_id}>
                    <tr id={item.package_item_id} className="border-b border-border scroll-mt-24">
                      <th scope="row" className={`${TD} font-semibold`}>
                        {item.original_filename ?? item.normalized_display_name}
                        {item.original_filename && item.original_filename !== item.normalized_display_name && (
                          <span className="block text-xs font-normal text-muted-foreground">Stored as {item.normalized_display_name}</span>
                        )}
                      </th>
                      <td className={TD}>{label(item.document_type)}</td>
                      <td className={TD}>{label(item.version_status)}</td>
                      <td className={TD}>{item.required_for_response ? "Yes" : "No"}</td>
                      <td className={`${TD} tabular-nums`}>{item.page_count ?? "—"}</td>
                      <td className={`${TD} tabular-nums whitespace-nowrap`}>{fileSize(item.size_bytes)}</td>
                      <td className={TD}>
                        {itemChunks.length > 0 ? `Yes — ${itemChunks.length} chunks` : "No"}
                      </td>
                      <td className={TD}>{label(item.source_type)}</td>
                      <td className={`${TD} font-mono text-xs`} title={item.checksum ?? undefined}>
                        {item.checksum ? item.checksum.slice(0, 12) : "—"}
                      </td>
                    </tr>
                    {itemChunks.length > 0 && (
                      <tr className="border-b border-border last:border-0">
                        <td colSpan={9} className="px-3 pb-3">
                          <details data-item={item.package_item_id} className="text-sm">
                            <summary className="cursor-pointer rounded-sm text-muted-foreground outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                              Show extracted text, {itemChunks.length} chunks
                            </summary>
                            <ul className="mt-2 grid gap-2">
                              {itemChunks.map((chunk, i) => (
                                <li key={i} data-locator={chunk.locator_value} className="scroll-mt-24 rounded-sm px-2 py-1">
                                  <span className="text-xs font-semibold text-muted-foreground">{chunk.locator_value}</span>
                                  <p className="text-pretty">
                                    {chunk.text.slice(0, CHUNK_CHARS)}
                                    {chunk.text.length > CHUNK_CHARS && "…"}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          </details>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      {suspectedMissing.length > 0 && (
        <div className="mb-4 rounded-lg border border-gov-amber/35 bg-gov-amber-tint p-4 text-sm">
          <p className="font-semibold text-gov-amber">The inventory suspects these are missing:</p>
          <ul className="mt-1 list-disc pl-5">
            {suspectedMissing.map((name) => (
              <li key={name} className="text-pretty">{name}</li>
            ))}
          </ul>
        </div>
      )}

      <Panel>
        <div className="border-b border-border px-6 py-4">
          <h2 className="text-base font-semibold">Portal checklist attestation</h2>
          <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
            Nine checks, the gaps you know about, and the blockers you hit. Submitting writes a new record — the earlier ones are kept.
          </p>
        </div>
        <AttestForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} defaults={defaults} submit={attest} />
      </Panel>
    </>
  );
}
