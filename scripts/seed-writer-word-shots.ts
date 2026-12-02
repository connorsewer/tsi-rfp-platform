/**
 * D-591 shots only (not part of the app). Run on the UI fixture after its seed. Saskatchewan's answered question
 * gets a sentence a writer said, cited by its answer as that writer's word, and a second answer whose word was
 * taken back. Prints the two evidence links to shoot. Nothing calls a model.
 *
 *   DATABASE_PATH=<fixture db> npx tsx scripts/seed-writer-word-shots.ts
 */
import path from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { people, response_items, rfp_opportunities, writer_words } from "@/lib/domain/schema";
import { writerWordId } from "@/lib/retrieve/writer-words";

function main() {
  // Never the live database: shots seed demo rows, so only a scratch file named on purpose.
  const target = process.env.DATABASE_PATH;
  if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite") || process.env.RAILWAY_ENVIRONMENT) {
    console.error("Set DATABASE_PATH to a scratch fixture file. The live database is never seeded.");
    process.exit(1);
  }
  const db = openDb(target);
  const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.includes("Saskatchewan"))!;
  const writer = db.select().from(people).all()[0];
  const answers = [...latestResponses(db, rfp.rfp_id).values()].slice(0, 2);
  const said = ["TSI returns accounts placed for collection after six years, at no cost to the client.", "TSI sends the Province a written report on every account each month."];
  answers.forEach((a, n) => {
    const row = db
      .insert(writer_words)
      .values({ rfp_id: rfp.rfp_id, requirement_id: a.requirement_id, actor_id: writer.person_id, words: said[n], via: "ask", ...(n === 1 ? { taken_back_at: new Date().toISOString(), taken_back_by: writer.person_id } : {}) })
      .returning()
      .get();
    const id = writerWordId(row.writer_word_id);
    db.update(response_items)
      .set({
        response_text: `${a.response_text}\n\n${said[n]}`,
        source_content_item_ids: [...a.source_content_item_ids, id],
        claims: [...a.claims, { claim_text: said[n], source_ids: [id], support_class: "direct_source" } as (typeof a.claims)[number]],
      })
      .where(eq(response_items.response_item_id, a.response_item_id))
      .run();
    console.log(`/rfps/${rfp.rfp_id}/drafting?requirement=${a.requirement_id}&ev=item:${id}:${a.response_item_id}`);
  });
}

main();
