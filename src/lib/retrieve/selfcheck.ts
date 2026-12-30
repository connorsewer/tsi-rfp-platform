/**
 * Self-check: `npx tsx src/lib/retrieve/selfcheck.ts`
 *
 * Imports the four content sources into `data/rfp.sqlite`, searches three real
 * Saskatchewan RFP 26-26 requirements, freezes one retrieval snapshot and
 * reloads it. Prints counts, the top five hits per query, and peak RSS.
 *
 * Env: DATABASE_PATH overrides the sqlite file. No model call is required — if
 * the judge is unavailable the rerank falls back to lexical order and says so.
 */
import fs from "node:fs";
import path from "node:path";

// Same convention as the gateway's self-check: keys come from .env, never from code.
try {
  process.loadEnvFile(".env");
} catch {
  // No .env here. The rerank falls back to lexical order and says so.
}
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openAppDb } from "@/lib/domain/db";
import { importAll } from "./import";
import { rawClient } from "./fts";
import { searchContent } from "./search";
import { loadSnapshotSources } from "./snapshot";
import { retrieveForRequirement } from "./retrieve";

const QUERIES: Array<{ label: string; text: string }> = [
  {
    label: "RBAC",
    text: "Describe your role-based access control model: how user roles and permissions to systems holding client data are defined, reviewed and revoked.",
  },
  {
    label: "MFA",
    text: "Describe your use of multi-factor authentication for remote access and for privileged accounts.",
  },
  {
    label: "Licensing in Canada",
    text: "Confirm that your firm is licensed and bonded as a collection agency in all Canadian provinces and territories where services will be provided.",
  },
];

const LOB = ["TSI_CANADA", "ARM", "OTHER"] as const;

let peakRss = 0;
function sampleRss() {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

async function main() {
  const timer = setInterval(sampleRss, 200);
  timer.unref();
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openAppDb(file);
  console.log(`db: ${file}`);

  const started = Date.now();
  const counts = await importAll(db, {
    onProgress: (m) => {
      sampleRss();
      console.log(`  ${m} (rss ${mb(process.memoryUsage().rss)})`);
    },
  });
  sampleRss();
  console.log(`\nimport finished in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log("counts:", JSON.stringify(counts, null, 2));

  const client = rawClient(db);
  const one = (sql: string) => (client.prepare(sql).get() as { n: number }).n;
  console.log("\ncontent_items:", one(`SELECT COUNT(*) AS n FROM content_items`));
  console.log("content_fts:", one(`SELECT COUNT(*) AS n FROM content_fts`));
  console.log("facts_registry:", one(`SELECT COUNT(*) AS n FROM facts_registry`), "(22 registry rows -> 23 after the split row, + 2 overlay)");
  console.log("  demo_overlay rows:", one(`SELECT COUNT(*) AS n FROM facts_registry WHERE source = 'demo_overlay'`));
  console.log("people:", one(`SELECT COUNT(*) AS n FROM people`), "domain_owners:", one(`SELECT COUNT(*) AS n FROM domain_owners`));

  for (const q of QUERIES) {
    const hits = searchContent(db, { query: q.text, lob: [...LOB], limit: 5 });
    console.log(`\n[${q.label}] ${hits.length} hits`);
    for (const h of hits) {
      console.log(
        `  ${h.lexical_rank}. ${h.title.slice(0, 82)}\n     usage=${h.usage_count ?? "-"} trust=${h.trust_status} origin=${h.origin} lob=${h.line_of_business_tags.join(",")} bm25=${h.score?.toFixed(2)}`,
      );
    }
  }

  // One snapshot, through the real gateway when it is available.
  let gateway: Pick<AiGateway, "judge"> | undefined;
  try {
    gateway = (await import("@/lib/ai-gateway")).gateway;
  } catch (err) {
    console.log("\ngateway unavailable, reranking will fall back to lexical:", (err as Error).message);
  }
  const { snapshot, sources } = await retrieveForRequirement(db, gateway, {
    rfp_id: "selfcheck-rfp",
    requirement_id: "selfcheck-req-mfa",
    requirement_text: QUERIES[1].text,
    lob: [...LOB],
    limit: 10,
  });
  console.log(`\nsnapshot ${snapshot.retrieval_snapshot_id.slice(0, 16)}… with ${sources.length} sources`);
  for (const s of sources.slice(0, 5)) {
    console.log(`  rank ${s.rank} (lexical ${s.lexical_rank}) score=${s.score ?? "null"} stale=${s.stale} ${s.title.slice(0, 70)}`);
  }
  const reloaded = loadSnapshotSources(db, snapshot.retrieval_snapshot_id);
  console.log(`reload: ${reloaded.length} sources, ${reloaded.filter((s) => s.stale).length} stale`);

  sampleRss();
  console.log(`\npeak rss ${mb(peakRss)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
