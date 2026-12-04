// Adds invented sent bids to the UI fixture so the Library's Bid filter has choices.
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
const db = openDb(process.env.DATABASE_PATH!);
const items = db.select({ id: S.content_items.content_item_id }).from(S.content_items).all().map((r) => r.id);
let n = 0;
const bid = (key: string, buyer: string, on: string, ids: string[]) => {
  for (const id of ids) {
    n++;
    db.insert(S.shipped_answers).values({ bid_key: key, buyer, shipped_on: on, entity: "TSI", kind: "question", question: `Q${n}`, answer_text: "A", piece_hash: `seed${n}`, source_file: "TSI Response.docx", ordinal: n, content_item_id: id, match: "same" }).run();
  }
};
bid("Added in Signet/Office of Federal Collections 2026-11-04", "Office of Federal Collections", "2026-11-04", items.slice(0, 22));
bid("Added in Signet/Lakeview Health, Billing Office 2026-10-22", "Lakeview Health, Billing Office", "2026-10-22", items.slice(15, 24));
bid("Government/Harbor County Treasurer", "Harbor County Treasurer", "2026-09-30", items.slice(30, 36));
bid("Healthcare 1/Pinecrest Medical Center", "Pinecrest Medical Center", "2026-08-12", items.slice(40, 44));
console.log("seeded", n);
