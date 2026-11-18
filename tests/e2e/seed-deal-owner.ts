/**
 * D-515: a Sales person who is deal owner on one RFP, so People shows their "Answer length on their RFPs"
 * field. Their email is long, as Sales addresses are, and the dialog must still fit at 400 px
 * (people-dialog.spec.ts). Runs after seed-replaces.ts and owns its Eastgate RFP. Nothing calls a model.
 */
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("Eastgate Gas"));
if (!rfp) throw new Error("The fixture has no Eastgate RFP: has seed-replaces.ts changed?");
const pat = db.insert(people).values({ name: "Pat Rivera", title: "VP Sales", department: "Sales", email: "pat.rivera@example.com", rfp_responsibility: "Healthcare sales" }).returning().get();
db.update(rfp_opportunities).set({ opportunity_owner_id: pat.person_id }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
