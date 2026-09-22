/**
 * Self-check: `npx tsx src/lib/draft/selfcheck.ts`
 *
 * Drafts the two Privacy & Security answers from Saskatchewan RFP 26-26 that the
 * citation-check spike used — role-based access control (4.01) and multi-factor
 * authentication (4.02) — runs the citation check over every claim, and prints
 * the draft, the verdicts, the five confidence bands, the routing and the cost.
 *
 * Two drafts, never more: this spends real provider money (AGENTS.md §8b).
 * If the provider refuses or fails, it prints the frozen source set and stops.
 *
 * Env: DATABASE_PATH overrides the sqlite file; RFP_ID overrides the RFP.
 */
import { and, eq, like } from "drizzle-orm";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the gateway will say what is missing and the run stops with a reason.
}

import fs from "node:fs";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { draftResponse, openQuestionsFor } from "./draft";
import { checkCitations } from "./citation-check";
import { bandFor, routingFor } from "./confidence";
import { frozenSourcesFor } from "./sources";

const ANSWERS_FILE = "data/demo/appendix-e-answers.json";

/** The two requirements, matched by what they say rather than by row number. */
const TARGETS = [
  { name: "RBAC (4.01)", match: /role-based access control/i, answer_key: "Privacy & Security!F4", chunk: "Privacy & Security row 4" },
  { name: "MFA (4.02)", match: /multi-factor authentication/i, answer_key: "Privacy & Security!F5", chunk: "Privacy & Security row 5" },
];

/**
 * ponytail: the extraction pass in `data/rfp.sqlite` stopped before the Privacy &
 * Security sheet, so the two requirements this check needs may not exist as rows.
 * When they don't, seed them from the `document_chunks` row the ingest module
 * already stored — same text, same locator. Re-running extraction removes the need.
 */
function findOrSeedRequirement(db: Db, rfp_id: string, target: (typeof TARGETS)[number]) {
  const existing = db
    .select()
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .find((r) => target.match.test(r.requirement_text));
  if (existing) return { requirement: existing, seeded: false };

  const chunk = db
    .select()
    .from(document_chunks)
    .where(and(eq(document_chunks.rfp_id, rfp_id), like(document_chunks.locator_value, target.chunk)))
    .get();
  if (!chunk) return { requirement: null, seeded: false };
  const [sheet, row] = target.chunk.split(" row ");
  const requirement = db
    .insert(requirements)
    .values({
      rfp_id,
      requirement_text: chunk.text,
      normalized_requirement: chunk.text.toLowerCase(),
      category: "security",
      kind: "question",
      mandatory_level: "scored",
      response_type: "narrative",
      source_label: chunk.locator_value,
      answer_slot: { sheet, cell: `F${row}` },
      ordinal: 9000 + Number(row),
    })
    .returning()
    .get();
  return { requirement, seeded: true };
}

const STOPWORDS = new Set("the a an and or of to in for with on at by is are be as that this it its we our you your from not all any each per".split(" "));
const keywords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3 && !STOPWORDS.has(w)),
  );

/** Sanity figure, not a metric: how much of TSI's real answer's vocabulary the draft reaches. */
function overlap(draft: string, real: string) {
  const a = keywords(draft);
  const b = keywords(real);
  const shared = [...b].filter((w) => a.has(w));
  return { shared: shared.length, real_terms: b.size, draft_terms: a.size, share: b.size ? shared.length / b.size : 0, examples: shared.slice(0, 12) };
}

const usd = (n: number) => `$${n.toFixed(4)}`;
const band = (name: string, value: number) => `${name} ${value.toFixed(2)} (${bandFor(value)})`;

async function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const rfp = process.env.RFP_ID
    ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, process.env.RFP_ID)).get()
    : db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get();
  if (!rfp) throw new Error("No Saskatchewan RFP in this database. Run the ingest self-check first.");
  console.log(`RFP ${rfp.rfp_name}\n  ${rfp.rfp_id} · ${rfp.line_of_business} · ${rfp.lifecycle_state}`);

  const { gateway } = await import("@/lib/ai-gateway");
  const real: Record<string, string> = fs.existsSync(ANSWERS_FILE) ? JSON.parse(fs.readFileSync(ANSWERS_FILE, "utf8")) : {};
  const correlation_id = `draft-selfcheck-${Date.now()}`;
  let total = 0;

  for (const target of TARGETS) {
    console.log(`\n${"=".repeat(78)}\n${target.name}`);
    const { requirement, seeded } = findOrSeedRequirement(db, rfp.rfp_id, target);
    if (!requirement) {
      console.log(`  No requirement and no document chunk matches ${target.chunk}. Skipped.`);
      continue;
    }
    if (seeded) console.log(`  (seeded the requirement row from document chunk "${target.chunk}")`);
    console.log(`  ${requirement.requirement_text.replace(/\s+/g, " ").slice(0, 300)}`);

    let drafted;
    try {
      drafted = await draftResponse(db, gateway, { rfp_id: rfp.rfp_id, requirement_id: requirement.requirement_id, correlation_id });
    } catch (err) {
      console.log(`\n  The provider failed: ${(err as Error).message}`);
      console.log("  Stopping here. Nothing was written for this requirement.");
      break;
    }
    total += drafted.cost_usd;

    if (drafted.retrieval_snapshot_id) {
      const frozen = frozenSourcesFor(db, drafted.retrieval_snapshot_id);
      console.log(`\n  Frozen source set (snapshot ${drafted.retrieval_snapshot_id.slice(0, 12)}…): ${frozen.ids.length} used, ${frozen.stale.length} stale`);
      for (const s of frozen.used) console.log(`    ${s.rank}. ${s.title.slice(0, 74)} · used ${s.usage_count ?? 0} times · ${s.trust_status}`);
      for (const s of frozen.stale) console.log(`    stale, excluded: ${s.title.slice(0, 70)}`);
    }
    if (drafted.status !== "ok" || !drafted.response_item) {
      console.log(`\n  No draft: ${drafted.reason}`);
      continue;
    }

    const item = drafted.response_item;
    console.log(`\n  Draft v${item.version} (${item.response_text.length} chars, ${drafted.input_tokens} in / ${drafted.output_tokens} out tokens, ${usd(drafted.cost_usd)})`);
    console.log(`  ${item.response_text.replace(/\n/g, "\n  ")}`);

    const check = await checkCitations(db, gateway, item.response_item_id, correlation_id);
    total += check.cost_usd;
    const counts = { green: 0, amber: 0, red: 0, blocked: 0 };
    for (const flag of check.flags) counts[flag.verdict] += 1;
    console.log(`\n  Citation check: ${check.calls} judge calls, ${usd(check.cost_usd)} — ${counts.green} green, ${counts.amber} amber, ${counts.red} red`);
    for (const claim of item.claims) {
      console.log(`    · ${claim.claim_text.slice(0, 120)}  [${claim.support_class}]`);
      for (const flag of check.flags.filter((f) => f.claim_text === claim.claim_text)) console.log(`        ${flag.verdict.toUpperCase()} ${flag.detail}`);
    }

    const profile = { ...item.confidence_profile!, source_support: check.source_support };
    const routing = routingFor(profile, policy);
    console.log(
      `\n  Confidence: ${[
        band("source support", profile.source_support),
        band("coverage", profile.requirement_coverage),
        band("freshness", profile.freshness),
        band("promise risk", profile.promise_risk),
        band("overall", profile.overall),
      ].join(" · ")}`,
    );
    console.log(`  Routing: ${routing.required_reviews.length ? routing.required_reviews.join(", ") : "no review triggered"} -> status ${routing.status}`);
    if (item.unsupported_inferences.length) console.log(`  Unsupported: ${item.unsupported_inferences.join(" | ")}`);
    const open = openQuestionsFor(db, item.ai_run_id);
    if (open.length) console.log(`  Open questions: ${open.join(" | ")}`);
    if (drafted.rejected_source_ids.length) console.log(`  Rejected citations (outside the frozen set): ${drafted.rejected_source_ids.join(", ")}`);

    const answer = real[target.answer_key];
    if (answer) {
      const o = overlap(item.response_text, answer);
      console.log(
        `\n  Sanity overlap with TSI's real answer (${target.answer_key}): ${o.shared}/${o.real_terms} of its terms (${(o.share * 100).toFixed(0)}%), draft has ${o.draft_terms} terms.`,
      );
      console.log(`    shared: ${o.examples.join(", ")}`);
      console.log("    This is a sanity figure, not a quality metric. A person still reads both.");
    }
  }

  console.log(`\n${"=".repeat(78)}\nTotal for this self-check: ${usd(total)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
