/**
 * D-378 PR 2 shots only (not part of the app): after the UI fixture, unreviewed answers that TSI sent word
 * for word in 2 to 4 bids this year, most of them owned by one compliance person, so To review › Sent before
 * has a batch to show. Nothing calls a model: the bids are written as shipped rows.
 */
import { and, eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { content_items, people, shipped_answers } from "@/lib/domain/schema";
import { sentBefore } from "@/lib/library/sent-before";

const db = openDb(process.env.DATABASE_PATH!);
const lisa = db.select().from(people).where(eq(people.name, "Lisa Reese")).get()?.person_id ?? db.insert(people).values({ name: "Lisa Reese", department: "Compliance" }).returning().get().person_id;
const buyers = ["City of Columbus Utilities", "University of Iowa Health Care", "Maricopa County", "Duke Energy", "State of Ohio Treasury", "Denver Health"];
const day = (monthsAgo: number, d: number) => {
  const x = new Date();
  x.setUTCMonth(x.getUTCMonth() - monthsAgo, d);
  return x.toISOString().slice(0, 10);
};
const items = db
  .select({ id: content_items.content_item_id, body: content_items.content_text_or_reference, title: content_items.title })
  .from(content_items)
  .where(and(eq(content_items.trust_status, "imported_unreviewed"), eq(content_items.content_type, "atomic_answer")))
  .limit(60)
  .all();
let n = 0;
for (const [i, it] of items.entries()) {
  const bids = 2 + (i % 3);
  for (let b = 0; b < bids; b++) {
    const buyer = buyers[(i + b) % buyers.length];
    n++;
    db.insert(shipped_answers).values({ bid_key: `Shots/${buyer}`, buyer, shipped_on: day(1 + b * 3 + (i % 2), 3 + ((i * 7) % 24)), kind: "question", question: it.title, answer_text: it.body, piece_hash: `shot-${n}`, source_file: `${buyer}.docx`, ordinal: n, content_item_id: it.id, match: "same" }).run();
  }
  if (i % 4 !== 3) db.update(content_items).set({ owner_id: lisa }).where(eq(content_items.content_item_id, it.id)).run();
}
console.log(`Sent before: ${sentBefore(db).size} of ${items.length} entries given bids.`);
