/**
 * Self-check: `npx tsx src/lib/governance/selfcheck.ts`
 *
 * Runs the number, certification, promise and trust checks over two fixture
 * drafts against `data/rfp.sqlite`, and prints every flag. Fixture A is the
 * demo's worst case: a headcount the D1 overlay supersedes, two blocked D3
 * certification claims and a recovery guarantee.
 *
 * The judge calls go to TypeSafe (no provider spend). Without TYPESAFE_API_KEY
 * the number check falls back to exact matching and says so on every flag.
 *
 * Env: DATABASE_PATH overrides the sqlite file.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the run continues on the exact-match fallback and says so.
}

import { desc } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { facts_registry, response_items, type GovernanceFlag } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { certificationCheck } from "./certifications";
import { certificationsFact } from "./certifications-fact";
import { numberCheck } from "./numbers";
import { promiseCheck } from "./promises";
import { registryOverlayView } from "./registry";
import { runGovernance } from "./run";
import { trustFlags } from "./trust";

const FIXTURES = [
  {
    name: "Fixture A — company profile",
    text:
      "TSI employs 4,900 employees and manages $60B+ in receivables for its clients. " +
      "TSI is HITRUST certified and ISO 27001 certified, and maintains SOC 2 Type II controls. " +
      "For this engagement we guarantee a 30% lift in recovery.",
  },
  {
    name: "Fixture B — performance and service levels",
    text:
      "PULSE overturns 86% of denials and TSI has served this market for over 50 years from 20 locations. " +
      "TSI will acknowledge every escalation within 2 business days.",
  },
];

const ICON: Record<GovernanceFlag["verdict"], string> = { green: "GREEN  ", amber: "AMBER  ", red: "RED    ", blocked: "BLOCKED" };

function printFlags(flags: GovernanceFlag[]) {
  if (flags.length === 0) {
    console.log("    no flags");
    return;
  }
  for (const flag of flags) {
    console.log(`    ${ICON[flag.verdict]} ${flag.kind}  ${flag.detail}`);
    if (flag.claim_text) console.log(`            claim: ${flag.claim_text.slice(0, 140)}`);
  }
}

/**
 * TypeSafe only. Without a key the judge is treated as unavailable rather than
 * falling through to a provider: no OpenAI spend from a self-check (plan §8b).
 */
function judgeOnlyGateway(gateway: AiGateway): AiGateway {
  const available = Boolean(process.env.TYPESAFE_API_KEY);
  return {
    generate: gateway.generate,
    judge: (state, questions, opts) => {
      if (!available) throw new Error("TYPESAFE_API_KEY is not set");
      return gateway.judge(state, questions, { ...opts, adapter: "typesafe" });
    },
  };
}

async function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const { gateway } = await import("@/lib/ai-gateway");
  const judgeOnly = judgeOnlyGateway(gateway);
  console.log(`Judge: ${process.env.TYPESAFE_API_KEY ? "TypeSafe (calibrated)" : "unavailable — number check runs exact-match only"}`);

  const facts = db.select().from(facts_registry).all();
  const overlay = registryOverlayView(db).filter((r) => r.pending_sign_off);
  console.log(`Facts registry: ${facts.length} rows, ${overlay.length} pending sign-off`);
  for (const row of overlay) {
    const supersedes = row.supersedes ? `, supersedes ${row.supersedes.value_text}` : "";
    console.log(`  ${row.label}: ${row.value_text} (${row.source}${supersedes})`);
  }

  const certifications = certificationsFact(facts)?.value_text;
  const correlation_id = `governance-selfcheck-${Date.now()}`;
  let cost = 0;

  for (const fixture of FIXTURES) {
    console.log(`\n${"=".repeat(78)}\n${fixture.name}\n  ${fixture.text}`);

    const numbers = await numberCheck(db, judgeOnly, fixture.text, correlation_id);
    cost += numbers.cost_usd;
    console.log(`\n  Numbers (${numbers.calls} judge calls${numbers.fallback ? ", judge unavailable" : ""}):`);
    printFlags(numbers.flags);

    console.log("\n  Certifications:");
    printFlags(certificationCheck(fixture.text, certifications));

    const promises = await promiseCheck(judgeOnly, fixture.text, [], correlation_id).catch((err: Error) => {
      console.log(`    promise check skipped: ${err.message}`);
      return null;
    });
    if (promises) {
      cost += promises.cost_usd;
      console.log(`\n  Promises (promise risk ${promises.promise_risk.toFixed(2)}):`);
      printFlags(promises.flags);
    }
  }

  console.log(`\n${"=".repeat(78)}\nAmber means not in the registry yet: the list of facts someone must verify.`);

  const drafted = db.select().from(response_items).orderBy(desc(response_items.created_at)).get();
  if (!drafted) {
    console.log("\nNo response item in this database yet, so the trust check had nothing to read. The fixture drafts are enough.");
  } else {
    console.log(`\nReal draft ${drafted.response_item_id.slice(0, 8)}… (v${drafted.version}, ${drafted.source_content_item_ids.length} cited sources)`);
    console.log("  Trust status of the cited library items:");
    printFlags(trustFlags(db, drafted));
    const run = await runGovernance(db, judgeOnly, drafted.response_item_id, correlation_id);
    cost += run.cost_usd;
    console.log(
      `\n  runGovernance: ${run.flags.length} flags — ${run.counts.green} green, ${run.counts.amber} amber, ${run.counts.red} red, ${run.counts.blocked} blocked;` +
        ` risk ${run.risk_score.toFixed(1)}, promise risk ${run.promise_risk.toFixed(2)}, status ${run.status}`,
    );
    printFlags(run.flags);
  }

  console.log(`\nSpend for this self-check: $${cost.toFixed(4)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
