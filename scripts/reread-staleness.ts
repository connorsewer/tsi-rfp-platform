/**
 * `npx tsx scripts/reread-staleness.ts [--dry-run] [--all] [--max-jev 500]`
 *
 * D-063 (audit A-05). Asks the library's one out-of-date question of entries whose only read
 * is the tagging pass's old one, flagged entries first. Without `--all` it reads only the
 * entries the old question flagged, so the Cleanup filter's "Likely out of date" is the new
 * read's. Jev calls only (no OpenAI spend), capped by `--max-jev`. Resumable: an entry with a
 * read of its current text is skipped. `--dry-run` prints the count and makes no call.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import { randomUUID } from "node:crypto";
import { notInArray } from "drizzle-orm";
import { judge } from "@/lib/ai-gateway/judge";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/library/cleanup";
import { readStaleness } from "@/lib/library/stale-read";
import { stalenessOf, staleText, type StaleMark } from "@/lib/library/staleness";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const has = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const maxJev = flag("max-jev") !== null ? Number(flag("max-jev")) : 500;
  const rows = db.select().from(content_items).where(notInArray(content_items.trust_status, [...RETIRED_TRUST])).all();
  const todo = rows
    .filter((r) => {
      const mark = (r.metadata as { stale_read?: StaleMark } | null)?.stale_read;
      if (mark?.content_hash === r.content_hash) return false;
      const old = stalenessOf(r);
      return has("all") ? old !== null : !!old?.stale;
    })
    .sort((a, b) => Number(!!stalenessOf(b)?.stale) - Number(!!stalenessOf(a)?.stale))
    .slice(0, maxJev);
  const wasFlagged = todo.filter((r) => stalenessOf(r)?.stale).length;
  console.log(`${todo.length} entries to read again (${wasFlagged} flagged by the old question), cap ${maxJev} Jev calls.`);
  if (has("dry-run") || !todo.length) return;

  const correlation_id = `reread-staleness-${randomUUID()}`;
  const { reads } = await readStaleness(
    db,
    { judge: (state, questions, opts) => judge(state, questions, opts, db) },
    todo.map((r) => ({ source_id: r.content_item_id, text: staleText(r.title, r.content_text_or_reference) })),
    { rfp_id: null, correlation_id, feature: "library_stale" },
  );
  const now = new Map(db.select().from(content_items).all().map((r) => [r.content_item_id, r] as const));
  const still = todo.filter((r) => stalenessOf(now.get(r.content_item_id)!)?.stale).length;
  console.log(`Read ${reads.length} of ${todo.length}. Still out of date: ${still}. Cleared: ${wasFlagged - Math.min(still, wasFlagged)}.`);
}

main();
