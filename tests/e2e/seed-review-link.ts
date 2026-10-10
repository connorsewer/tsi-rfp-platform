/**
 * G-31. Run by scripts/fixture-server.sh (FIXTURE_SEED_EXTRA) after the UI fixture is seeded: mints one
 * review link for answer 4.01's approved version, to Dani, and leaves its path where the specs read it
 * (E2E_REVIEW_LINK_FILE). The token is made here and never stored in the database, only its hash.
 */
import fs from "node:fs";
import { and, eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, response_items } from "@/lib/domain/schema";
import { createReviewRequest } from "@/lib/review/review-links";

const db = openDb(process.env.DATABASE_PATH!);
const answer = db.select().from(response_items).where(and(eq(response_items.version, 2), eq(response_items.status, "approved"))).get();
const dani = db.select().from(people).where(eq(people.name, "Danielle (Dani) Smathers")).get();
if (!answer || !dani) throw new Error("The UI fixture has no answer 4.01 v2 or no Dani: has seedUiFixture changed?");
const link = createReviewRequest(db, { target_type: "response_item", target_id: answer.response_item_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker" });
if (!link.ok) throw new Error(link.message);
fs.writeFileSync(process.env.E2E_REVIEW_LINK_FILE!, link.path);

// Where the fixture's own rows end, so teardown.ts can tell a row the browser caused from a seeded one.
const last = (table: string) => (db.$client.prepare(`select coalesce(max(rowid), 0) as n from ${table}`).get() as { n: number }).n;
fs.writeFileSync(process.env.E2E_SEEDED_FILE!, JSON.stringify({ ai_runs: last("ai_runs"), jobs: last("jobs") }));
