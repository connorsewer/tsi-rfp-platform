import { asc, eq, inArray } from "drizzle-orm";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { Citation } from "@/components/rfp/citation";
import { GovernanceChip, type Verdict } from "@/components/rfp/chips";
import { label } from "@/components/rfp/labels";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { ConfirmForm } from "@/components/extract/confirm-form";
import { RunExtraction } from "@/components/extract/run-extraction";
import { AutoRefresh } from "@/components/extract/auto-refresh";
import { getDb } from "@/lib/domain/db";
import { extracted_fields, source_references } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { latestExtractionJob } from "@/lib/extract/run";
import { isJobLive } from "@/lib/extract/jobs";
import { confirmExtractedField, startExtraction } from "./actions";

export const metadata = { title: "Extraction · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

/** Status to verdict. Conflicting reads red because two sources disagree and a person must pick. */
const STATUS_VERDICT: Record<string, Verdict> = {
  found: "green",
  human_confirmed: "green",
  ambiguous: "amber",
  missing: "amber",
  not_applicable: "amber",
  conflicting: "red",
};

export default async function ExtractionPage({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();

  const fields = await db
    .select()
    .from(extracted_fields)
    .where(eq(extracted_fields.rfp_id, rfp_id))
    .orderBy(asc(extracted_fields.field_name), asc(extracted_fields.created_at))
    .all();

  const refIds = fields.flatMap((f) => f.source_reference_ids as string[]);
  const refs = refIds.length ? await db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const refById = new Map(refs.map((r) => [r.source_reference_id, r] as const));

  const job = latestExtractionJob(db, rfp_id);
  const running = isJobLive(job);

  return (
    <>
      <PageHeader
        title="Extraction"
        lede="What the package says about itself, with the page it was read from. Only a found field above the confidence bar reaches the RFP on its own; everything else waits for a person."
        actions={<RunExtraction rfpId={rfp_id} start={startExtraction} running={running} label={fields.length ? "Run extraction again" : "Run extraction"} />}
      />

      <AutoRefresh active={running} />
      {job && (
        <p className="mb-4 text-sm text-muted-foreground" role="status">
          Last run: {label(job.status)} — {job.progress_message ?? "no detail"}
          {job.status === "running" && ` (${Math.round(job.progress * 100)}%)`}
          {job.error && <span className="text-gov-red"> {job.error}</span>}
        </p>
      )}

      <Panel className="overflow-x-auto" scrollLabel="Extracted fields table">
        {fields.length === 0 ? (
          <EmptyState
            title="Nothing extracted yet"
            body="Run extraction once the package is attested. Each field lands here with its status, its confidence band and a citation back to the page it came from."
          />
        ) : (
          <table className="w-full min-w-[1100px] border-collapse">
            <caption className="sr-only">Extracted metadata fields with status, confidence and citations</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Field</th>
                <th scope="col" className={TH}>Value in the package</th>
                <th scope="col" className={TH}>Normalized</th>
                <th scope="col" className={TH}>Confidence</th>
                <th scope="col" className={TH}>Status</th>
                <th scope="col" className={TH}>Citations</th>
                <th scope="col" className={TH}>Confirm</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field) => {
                const citations = (field.source_reference_ids as string[]).map((id) => refById.get(id)).filter((r) => r !== undefined);
                const confirmed = field.status === "human_confirmed";
                return (
                  <tr key={field.extracted_field_id} className="border-b border-border last:border-0">
                    <th scope="row" className={`${TD} font-semibold`}>{label(field.field_name)}</th>
                    <td className={TD}>{field.human_value ?? field.extracted_value ?? <span className="text-muted-foreground">—</span>}</td>
                    <td className={`${TD} tabular-nums`}>{field.normalized_value ?? <span className="text-muted-foreground">—</span>}</td>
                    <td className={TD}><ConfidenceBand value={field.confidence} /></td>
                    <td className={TD}>
                      <GovernanceChip
                        verdict={STATUS_VERDICT[field.status] ?? "amber"}
                        explain={field.status === "conflicting" ? "Two or more sources disagree. Every citation is kept and nothing was written to the RFP." : (field.notes ?? undefined)}
                      >
                        {label(field.status)}
                      </GovernanceChip>
                      {confirmed && field.confirmed_by && (
                        <p className="mt-1 text-xs text-muted-foreground">by {field.confirmed_by}</p>
                      )}
                    </td>
                    <td className={TD}>
                      {citations.length === 0 ? (
                        <span className="text-muted-foreground">No citation</span>
                      ) : (
                        <ul className="flex flex-col gap-1">
                          {citations.map((ref) => (
                            <li key={ref.source_reference_id} className="text-sm">
                              <Citation rfpId={rfp_id} packageItemId={ref.source_object_id} locator={ref.locator_value} />
                              {ref.evidence_text && <span className="block text-xs text-muted-foreground">“{ref.evidence_text.slice(0, 160)}”</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td className={TD}>
                      {confirmed ? (
                        <span className="text-sm text-muted-foreground">Confirmed</span>
                      ) : (
                        <ConfirmForm
                          rfpId={rfp_id}
                          fieldId={field.extracted_field_id}
                          fieldName={label(field.field_name)}
                          suggested={field.normalized_value ?? field.extracted_value ?? ""}
                          actorId={DEMO_ACTOR_ID}
                          confirm={confirmExtractedField}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
