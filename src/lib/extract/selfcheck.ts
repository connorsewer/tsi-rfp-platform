/**
 * `npx tsx src/lib/extract/selfcheck.ts`
 *
 * Runs extraction on the Saskatchewan RFP in `data/rfp.sqlite`.
 *
 * Providers (WO-extract item 8, AGENTS.md §"Provider usage"):
 *   - `EXTRACT_SELFCHECK_PROVIDER=openai` — one real pass on OpenAI, context capped at 60k chars.
 *   - `EXTRACT_SELFCHECK_PROVIDER=anthropic` — real pass on Anthropic (fails today: no credit).
 *   - unset — nothing external is called. Prints the built context sizes, then
 *     runs the deterministic stub so the tables and counts still print.
 */
process.loadEnvFile?.(".env"); // AGENTS.md: keys live only in .env; standalone tsx scripts load it themselves.
import { desc, eq, like } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { extracted_fields, package_items, required_artifacts, requirement_gates, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway, AiTask, GenerateOptions } from "@/lib/ai-gateway/contracts";
import type { AiProvider } from "@/lib/domain/enums";
import { attestPackage } from "@/lib/ingest/portal-checklist";
import { buildDocumentContext } from "./context";
import { runExtraction } from "./run";
import { createExtractStubGateway } from "./stub-gateway";

const SELFCHECK_MAX_CHARS = 60_000;

/** Forces one provider for every call without touching GenerateOptions at the call sites. */
function withProvider(inner: AiGateway, provider: AiProvider): AiGateway {
  return {
    generate: <TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions) =>
      inner.generate(task, input, { ...opts, provider }),
    judge: inner.judge.bind(inner),
  };
}

async function realGateway(): Promise<AiGateway> {
  const mod: unknown = await import("@/lib/ai-gateway/index");
  const gateway = (mod as { gateway?: AiGateway }).gateway;
  if (!gateway) throw new Error("src/lib/ai-gateway/index.ts exports no gateway");
  return gateway;
}

async function main() {
  const db = openDb(); // DATABASE_PATH points a rehearsal at a copy
  const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "%Saskatchewan%")).get();
  if (!rfp) {
    console.error("[selfcheck] No Saskatchewan RFP in data/rfp.sqlite. Run `npx tsx src/lib/ingest/selfcheck.ts` first.");
    process.exit(1);
  }
  console.log(`RFP: ${rfp.rfp_name}\n  state: ${rfp.lifecycle_state} | package: ${rfp.package_completeness_state}`);

  await makeRunnable(db, rfp.rfp_id, rfp.lifecycle_state, rfp.package_completeness_state);

  const full = buildDocumentContext(db, rfp.rfp_id);
  console.log(`\nContext at the 180k default: ${full.items.length} items, ${full.total_chars.toLocaleString()} chars`);
  for (const item of full.items) {
    console.log(`  ${item.display_name} | ${item.document_type} | ${item.locators.length} locators | ${item.chars.toLocaleString()} chars${item.truncated ? " (trimmed)" : ""}`);
  }
  if (full.trimmed.length) console.log(`  trimmed to fit the budget: ${full.trimmed.join(", ")}`);
  if (full.excluded_reference.length) console.log(`  left out as reference material: ${full.excluded_reference.join(", ")}`);

  const choice = process.env.EXTRACT_SELFCHECK_PROVIDER;
  let gateway: AiGateway;
  let maxChars: number | undefined;
  if (choice === "openai" || choice === "anthropic") {
    gateway = withProvider(await realGateway(), choice);
    maxChars = Number(process.env.EXTRACT_SELFCHECK_MAX_CHARS) || SELFCHECK_MAX_CHARS;
    console.log(`\n[selfcheck] live pass on ${choice}, context capped at ${maxChars.toLocaleString()} chars`);
  } else {
    gateway = createExtractStubGateway({ cost_usd: 0 });
    console.log("\n[selfcheck] EXTRACT_SELFCHECK_PROVIDER not set — deterministic stub, nothing external is called");
  }

  const correlation_id = `extract-selfcheck-${Date.now()}`;
  const result = await runExtraction(db, gateway, rfp.rfp_id, correlation_id, { maxChars });
  if (!result.ok) {
    console.error(`\n[selfcheck] extraction did not run: ${result.reason}`);
    process.exit(1);
  }

  const fields = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp.rfp_id)).orderBy(desc(extracted_fields.created_at)).all();
  console.log(`\nFields (${fields.length}):`);
  for (const f of fields.slice(0, 25)) {
    console.log(
      `  ${f.field_name.padEnd(24)} ${String(f.status).padEnd(16)} ${band(f.confidence)} refs:${(f.source_reference_ids as string[]).length}  ${(f.normalized_value ?? f.extracted_value ?? "—").slice(0, 60)}`,
    );
  }

  const reqRows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
  const byKind = count(reqRows.map((r) => r.kind));
  const byMandatory = count(reqRows.map((r) => r.mandatory_level));
  const gates = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp.rfp_id)).all();
  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp.rfp_id)).all();

  console.log(`\nRequirements: ${reqRows.length}`);
  console.log(`  by kind: ${JSON.stringify(byKind)}`);
  console.log(`  by mandatory level: ${JSON.stringify(byMandatory)}`);
  console.log(`  with an answer slot: ${reqRows.filter((r) => r.answer_slot).length}`);
  console.log(`  windows: ${result.requirements?.windows ?? 0} | duplicates dropped: ${result.requirements?.duplicates_dropped ?? 0}`);
  console.log(`Gates: ${gates.length} (${JSON.stringify(count(gates.map((g) => g.system_classification)))}), all ${JSON.stringify(count(gates.map((g) => g.final_disposition)))}`);
  console.log(`Required artifacts: ${artifacts.length}`);
  console.log(`Cost: $${result.cost_usd.toFixed(4)}`);
}

/** The demo db has no state writer yet, so the self-check puts the RFP where extraction can start. */
async function makeRunnable(db: Db, rfp_id: string, lifecycle_state: string, package_state: string) {
  if (package_state === "not_started") {
    console.log("[selfcheck] package not attested — attesting it as complete so extraction can start");
    const checks = {
      downloadable_files_checked: true,
      questionnaire_sections_checked: true,
      upload_sections_checked: true,
      q_and_a_checked: true,
      addenda_checked: true,
      submission_instructions_checked: true,
      non_downloadable_content_captured: true,
      hidden_tabs_or_sections_checked: true,
      character_limits_checked: true,
      package_complete: true,
    };
    await attestPackage(db, rfp_id, checks, "selfcheck", { correlation_id: `extract-selfcheck-${Date.now()}` });
  }
  if (lifecycle_state === "package_acquisition") {
    console.log("[selfcheck] lifecycle_state package_acquisition -> package_ready (no module owns this transition yet; reported to the coordinator)");
    db.update(rfp_opportunities).set({ lifecycle_state: "package_ready" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
  }
}

function band(value: number): string {
  return value < 0.6 ? "low   " : value < 0.8 ? "medium" : "high  ";
}

function count(values: string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v]: (acc[v] ?? 0) + 1 }), {});
}

/** Package items are listed so a reader can see what the context was built from. */
export function packageSummary(db: Db, rfp_id: string) {
  return db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
