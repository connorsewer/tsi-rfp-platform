import { asc, eq, inArray } from "drizzle-orm";
import { Citation } from "@/components/rfp/citation";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { GovernanceChip, type Verdict } from "@/components/rfp/chips";
import { label } from "@/components/rfp/labels";
import { EmptyState, TabBar, Panel } from "@/components/rfp/page-header";
import { FilterChips } from "@/components/extract/filter-chips";
import { GateForm } from "@/components/extract/gate-form";
import { getDb } from "@/lib/domain/db";
import { MANDATORY_LEVEL } from "@/lib/domain/enums";
import { required_artifacts, requirement_gates, requirements, source_references } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { recordGateDisposition } from "./actions";

export const metadata = { title: "Requirements · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";
const KINDS = ["question", "instruction", "boilerplate"] as const;

/** A gate's classification, said plainly. Nothing here is a decision. */
const CLASSIFICATION_VERDICT: Record<string, Verdict> = {
  pass_candidate: "green",
  conditional_candidate: "amber",
  unresolved: "amber",
  likely_fail_candidate: "red",
};

const DISPOSITION_VERDICT: Record<string, Verdict> = {
  pass: "green",
  exception_approved: "green",
  equivalent_control_accepted: "green",
  unresolved: "amber",
  not_a_gate: "amber",
  fail: "red",
};

export default async function RequirementsPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const kindFilter = KINDS.includes(query.kind as (typeof KINDS)[number]) ? query.kind! : null;
  const mandatoryFilter = MANDATORY_LEVEL.includes(query.mandatory as (typeof MANDATORY_LEVEL)[number]) ? query.mandatory! : null;

  const db = getDb();
  const allRows = await db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
  const gates = await db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all();
  const artifacts = await db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();

  const rows = allRows.filter((r) => (!kindFilter || r.kind === kindFilter) && (!mandatoryFilter || r.mandatory_level === mandatoryFilter));
  const gateByRequirement = new Map(gates.map((g) => [g.requirement_id, g] as const));
  const requirementById = new Map(allRows.map((r) => [r.requirement_id, r] as const));

  const refIds = [...rows, ...gates, ...artifacts].flatMap((r) => r.source_reference_ids as string[]);
  const refs = refIds.length ? await db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const refById = new Map(refs.map((r) => [r.source_reference_id, r] as const));
  const citationsFor = (ids: string[]) => ids.map((id) => refById.get(id)).filter((r) => r !== undefined);

  const basePath = `/rfps/${rfp_id}/requirements`;
  const unresolved = gates.filter((g) => g.final_disposition === "unresolved").length;

  return (
    <>
      <TabBar
        title="Requirements"
        help={`${allRows.length} requirements${gates.length ? `, ${gates.length} of them read as a gate` : ""}. Each is atomic and cited.`}
      />

      {allRows.length === 0 ? (
        <Panel>
          <EmptyState
            title="No requirements yet"
            body="Run extraction on the extraction tab. Requirements land here with their mandatory level, response type, citations and any gate a person still has to settle."
          />
        </Panel>
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-2">
            <FilterChips name="kind" legend="Kind" options={KINDS} active={kindFilter} basePath={basePath} params={query} />
            <FilterChips name="mandatory" legend="Mandatory level" options={MANDATORY_LEVEL} active={mandatoryFilter} basePath={basePath} params={query} />
            <p className="text-sm text-muted-foreground">
              Showing {rows.length} of {allRows.length}.
            </p>
          </div>

          <Panel className="mb-6 overflow-x-auto" scrollLabel="Requirements table">
            <table className="w-full min-w-[1200px] border-collapse">
              <caption className="sr-only">Decomposed requirements with mandatory level, response type and citations</caption>
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className={TH}>Source label</th>
                  <th scope="col" className={TH}>Requirement</th>
                  <th scope="col" className={TH}>Kind</th>
                  <th scope="col" className={TH}>Mandatory</th>
                  <th scope="col" className={TH}>Response type</th>
                  <th scope="col" className={TH}>Category</th>
                  <th scope="col" className={TH}>Citations</th>
                  <th scope="col" className={TH}>Gate</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const gate = gateByRequirement.get(row.requirement_id);
                  const slot = row.answer_slot;
                  return (
                    <tr key={row.requirement_id} className="border-b border-border last:border-0">
                      <th scope="row" className={`${TD} whitespace-nowrap font-semibold`}>
                        {row.source_label ?? `#${row.ordinal + 1}`}
                        {slot && <span className="block text-xs font-medium text-muted-foreground">{slot.sheet} {slot.cell}</span>}
                      </th>
                      <td className={`${TD} max-w-[34rem]`}>
                        <p className="text-pretty">{row.requirement_text}</p>
                        {row.parent_requirement_id && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Part of: {requirementById.get(row.parent_requirement_id)?.source_label ?? "a multipart question"}
                          </p>
                        )}
                        {row.character_limit && <p className="mt-1 text-xs text-muted-foreground">{row.character_limit} character limit</p>}
                      </td>
                      <td className={TD}>{label(row.kind)}</td>
                      <td className={TD}>
                        <GovernanceChip verdict={row.mandatory_level === "mandatory" ? "red" : row.mandatory_level === "unknown" ? "amber" : "green"}>
                          {label(row.mandatory_level)}
                        </GovernanceChip>
                      </td>
                      <td className={TD}>{label(row.response_type)}</td>
                      <td className={TD}>{label(row.category)}</td>
                      <td className={TD}>
                        {citationsFor(row.source_reference_ids as string[]).length === 0 ? (
                          <span className="text-muted-foreground">No citation</span>
                        ) : (
                          <ul className="flex flex-col gap-1">
                            {citationsFor(row.source_reference_ids as string[]).map((ref) => (
                              <li key={ref.source_reference_id} className="text-sm">
                                <Citation rfpId={rfp_id} packageItemId={ref.source_object_id} locator={ref.locator_value} />
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className={TD}>
                        {gate ? (
                          <GovernanceChip verdict={CLASSIFICATION_VERDICT[gate.system_classification] ?? "amber"} explain={gate.system_rationale}>
                            {label(gate.system_classification)}
                          </GovernanceChip>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>
        </>
      )}

      {gates.length > 0 && (
        <Panel className="mb-6 p-5">
          <h2 className="text-base font-semibold">Gates</h2>
          <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
            The system recommends; a person decides. {unresolved} of {gates.length} are still unresolved, and no gate closes without an actor and a rationale.
          </p>
          <ul className="mt-4 flex flex-col gap-5">
            {gates.map((gate) => {
              const requirement = requirementById.get(gate.requirement_id);
              return (
                <li key={gate.gate_id} className="border-t border-border pt-4 first:border-0 first:pt-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <GovernanceChip verdict={CLASSIFICATION_VERDICT[gate.system_classification] ?? "amber"}>{label(gate.system_classification)}</GovernanceChip>
                    <GovernanceChip verdict={DISPOSITION_VERDICT[gate.final_disposition] ?? "amber"}>{label(gate.final_disposition)}</GovernanceChip>
                    <span className="text-sm font-semibold">{label(gate.gate_category)}</span>
                    <ConfidenceBand value={gate.confidence} />
                  </div>
                  <p className="mt-2 max-w-3xl text-pretty text-sm">{requirement?.requirement_text ?? "The requirement row is gone."}</p>
                  <p className="mt-1 max-w-3xl text-pretty text-sm text-muted-foreground">{gate.system_rationale}</p>
                  {citationsFor(gate.source_reference_ids as string[]).length > 0 && (
                    <ul className="mt-1 flex flex-wrap gap-3">
                      {citationsFor(gate.source_reference_ids as string[]).map((ref) => (
                        <li key={ref.source_reference_id} className="text-sm">
                          <Citation rfpId={rfp_id} packageItemId={ref.source_object_id} locator={ref.locator_value} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {gate.decided_by && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {label(gate.final_disposition)} by {gate.decided_by}
                      {gate.decision_notes ? ` — ${gate.decision_notes}` : ""}
                    </p>
                  )}
                  <div className="mt-3">
                    <GateForm rfpId={rfp_id} gateId={gate.gate_id} current={gate.final_disposition} suggested={gate.system_classification} actorId={DEMO_ACTOR_ID} record={recordGateDisposition} />
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      <Panel className="p-5">
        <h2 className="text-base font-semibold">Submission artifacts</h2>
        {artifacts.length === 0 ? (
          <p className="mt-2 max-w-2xl text-pretty text-sm text-muted-foreground">
            No artifact named yet. Signed forms and pricing sheets appear here once the instructions name them.
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {artifacts.map((artifact) => (
              <li key={artifact.required_artifact_id} className="flex flex-wrap items-center gap-2 text-[15px]">
                <span className="font-semibold">{artifact.name}</span>
                <GovernanceChip verdict={artifact.provided ? "green" : "amber"}>{artifact.provided ? "Provided" : "Not provided"}</GovernanceChip>
                {citationsFor(artifact.source_reference_ids as string[]).map((ref) => (
                  <Citation key={ref.source_reference_id} rfpId={rfp_id} packageItemId={ref.source_object_id} locator={ref.locator_value} />
                ))}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
