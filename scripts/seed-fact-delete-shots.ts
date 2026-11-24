/**
 * D-574 PR B shots only (not part of the app): after the UI fixture, four Library answers that state
 * Company revenue, read by the facts check, so the fact's panel lists them under "Delete fact".
 * Nothing calls a model: the check reads figures against the registry by value alone.
 */
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { checkLibraryFacts } from "@/lib/library/facts-check";
import { factLinkCounts } from "@/lib/library/fact-links";
import { contentHash } from "@/lib/retrieve/import";

const db = openDb(process.env.DATABASE_PATH!);
const bodies = [
  ["Company overview", "TSI reported revenue of $454M in its most recent fiscal year."],
  ["Financial stability", "With $454M in annual revenue, TSI has the scale to support a contract of this size."],
  ["Corporate profile for public sector", "TSI is a privately held company with $454M in revenue and offices across North America."],
  ["Size of the firm", "Our revenue of $454M places TSI among the largest firms in accounts receivable management."],
];
for (const [title, body] of bodies)
  db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", trust_status: "imported_unreviewed" }).run();
// tsx runs this as CommonJS, so no top-level await.
void checkLibraryFacts(db, null).then(() => console.log(`Company revenue is stated in ${factLinkCounts(db).get("company-revenue")?.answers ?? 0} Library answers.`));
