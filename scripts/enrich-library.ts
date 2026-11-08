/**
 * `npx tsx scripts/enrich-library.ts [--dry-run] [--limit N] [--max-usd 3] [--max-jev 5000]`
 *
 * The library tagging pass (D-020): Jev proposes topic, line of business, out-of-date and
 * document type; AI-TASK-012 on the fast tier writes a summary line and reads certificate
 * dates. Paid calls, capped: $3 of OpenAI spend and 5,000 Jev calls per run by default, on
 * top of OPENAI_SPEND_CEILING_USD. Resumable: rerun to continue after a cap or a failure.
 *
 * Run after `scripts/import-library-docs.ts` so documents get their summaries too, and after
 * `scripts/refine-library.ts` so folded duplicates aren't paid for.
 * `--dry-run` prints the item count and an estimate and makes no call.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import { desc, notInArray, sql } from "drizzle-orm";
import { generate } from "@/lib/ai-gateway/gateway";
import { judge } from "@/lib/ai-gateway/judge";
import { getPrices, getTiers, priceFor } from "@/lib/ai-gateway/settings";
import { libraryItemSummarizerTask } from "@/lib/ai-gateway/tasks/library-item-summarizer";
import { openAppDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { enrichLibrary } from "@/lib/retrieve/enrich";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const has = (name: string) => process.argv.includes(`--${name}`);
const num = (name: string) => (flag(name) !== null ? Number(flag(name)) : undefined);

async function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const limit = num("limit");
  const maxUsd = num("max-usd") ?? 3;
  const maxJudgeCalls = num("max-jev") ?? 5_000;

  if (has("dry-run")) {
    const rows = db
      .select({ hash: content_items.content_hash, len: sql<number>`min(length(${content_items.content_text_or_reference}), 4000) + length(${content_items.title})`, meta: content_items.metadata })
      .from(content_items)
      .where(notInArray(content_items.trust_status, ["archived", "superseded", "rejected"]))
      .orderBy(desc(sql`coalesce(${content_items.usage_count}, 0)`))
      .all()
      .filter((r) => {
        const m = r.meta as { enrichment?: { content_hash?: string }; refine?: { duplicate_of?: string } };
        return m.enrichment?.content_hash !== r.hash && !m.refine?.duplicate_of;
      })
      .slice(0, limit);
    const tiers = await getTiers(db);
    const price = priceFor(await getPrices(db), tiers.fast.model_id);
    // About 4 characters a token plus the task's fixed prompt in; about 200 tokens out, reasoning
    // included (a 3-item trial on gpt-6-luna measured 850-920 in and 183-204 out, $0.00019 each).
    const inTok = rows.reduce((n, r) => n + r.len / 4 + 600, 0);
    const outTok = rows.length * 200;
    const usd = price ? (inTok * price.input_per_million_usd + outTok * price.output_per_million_usd) / 1_000_000 : null;
    console.log(`${rows.length} items to enrich on ${tiers.fast.model_id}.`);
    console.log(`Summary estimate: ${Math.round(inTok).toLocaleString()} tokens in, ${outTok.toLocaleString()} out, ${usd === null ? "unpriced model" : `about $${usd.toFixed(2)}`} (cap $${maxUsd}).`);
    console.log(`Jev: ${rows.length} calls (cap ${maxJudgeCalls}); TypeSafe returns no price.`);
    return;
  }

  const r = await enrichLibrary(
    db,
    {
      judge: (state, questions, opts, d) => judge(state, questions, opts, d),
      summarize: (input, opts, d) => generate(libraryItemSummarizerTask, input, opts, d),
    },
    {
      limit,
      maxUsd,
      maxJudgeCalls,
      concurrency: num("concurrency") ?? 8,
      skipJudge: has("skip-jev"),
      skipSummary: has("skip-summary"),
      onProgress: (m) => console.log(m),
    },
  );
  console.log(`\n${r.done} enriched this run, ${r.already_done} were already done, ${r.failed.length} failed.`);
  console.log(`Topics added: ${r.topics_added}. Flagged out of date: ${r.out_of_date}. Review dates read from documents: ${r.dates_read}.`);
  console.log(`OpenAI spend this run: $${r.spend_usd.toFixed(3)}. Jev calls: ${r.judge_calls}.`);
  if (r.stopped) console.log(`Stopped early: ${r.stopped.replace("_", " ")}. Rerun to continue.`);
  for (const f of r.failed.slice(0, 10)) console.log(`  failed: ${f.title}: ${f.error}`);
  console.log(`Correlation id: ${r.correlation_id}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
