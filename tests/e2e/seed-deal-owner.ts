/**
 * D-515: Dani Smathers (the UI fixture) is deal owner on one RFP, so People shows their "Answer length on their
 * RFPs" field, and people-dialog.spec.ts checks the window fits at 400 px with either length chosen. Dani gets a
 * long email, as Sales addresses are, so that check also covers a long value in a text field. No person is
 * added, so People's tables keep the rows other specs read. Runs after seed-replaces.ts
 * and owns the Eastgate RFP. Nothing calls a model.
 */
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("Eastgate Gas"));
if (!rfp) throw new Error("The fixture has no Eastgate RFP: has seed-replaces.ts changed?");
const dani = db.select().from(people).where(eq(people.name, "Danielle (Dani) Smathers")).get();
if (!dani) throw new Error("The UI fixture has no Dani: has seedUiFixture changed?");
db.update(people).set({ email: "danielle.smathers.client-audits@example.com" }).where(eq(people.person_id, dani.person_id)).run();
db.update(rfp_opportunities).set({ opportunity_owner_id: dani.person_id }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
