/**
 * D-481 step 3 shots only (not part of the app): after the UI fixture, the SGI RFP's questions get writers
 * as the open-work mockups have them (some on Neil, some on Joana, the rest with no writer yet), and one
 * gate gets Lisa as its expert. The fixture's 4.01, approved over its "HITRUST certified" flag, gets a newer
 * approved version without that line, so no shot shows a claim TSI cannot make (TSI is ISO 27001 aligned and has no HITRUST; #1012 and #1014 fix the
 * fixture itself). Nothing calls a model. It refuses the demo db and anything under the live site's data folder.
 */
import path from "node:path";
import { and, eq, inArray, like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, requirement_gates, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const target = process.env.DATABASE_PATH;
if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite") || path.resolve(target).startsWith("/app/data/")) {
  console.error("Set DATABASE_PATH to a UI fixture made by scripts/seed-ui-fixture.ts. The demo db and the live site are never touched.");
  process.exit(1);
}
const db = openDb(target);
// Due in two weeks, with Nikki as the deal owner, so Today shows the RFP's open work (a passed deadline asks "Did this go out?" alone).
db.update(rfp_opportunities).set({ submission_deadline: new Date(Date.now() + 14 * 86_400_000).toISOString(), opportunity_owner_id: "nikki.parker" }).where(eq(rfp_opportunities.rfp_id, SGI)).run();
const person = (name: string) => db.insert(people).values({ name, email: `${name.split(" ")[0].toLowerCase()}@example.com` }).returning().get().person_id;
const neil = person("Neil Barker");
const joana = person("Joana Moreira");
const lisa = person("Lisa Reese");

const questions = db.select().from(requirements).where(eq(requirements.rfp_id, SGI)).all().filter((r) => r.kind === "question");
if (questions.length < 12) throw new Error("The UI fixture has too few questions on SGI.");
const write = (ids: string[], who: string) => db.update(requirements).set({ proposed_domain_owner_id: who }).where(inArray(requirements.requirement_id, ids)).run();
const third = Math.floor(questions.length / 3);
write(questions.slice(0, third).map((q) => q.requirement_id), neil);
write(questions.slice(third, 2 * third).map((q) => q.requirement_id), joana);

const gate = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, SGI)).get();
if (gate) db.update(requirements).set({ expert_person_id: lisa, expert_set_by: "nikki.parker" }).where(eq(requirements.requirement_id, gate.requirement_id)).run();
// A newer approved version of each answer that says HITRUST, with those paragraphs left out: the override's recheck
// row then names an older version and leaves Today, and the record's history stays as it is (events are append-only).
for (const v of db.select().from(response_items).where(and(eq(response_items.rfp_id, SGI), like(response_items.response_text, "%HITRUST%"))).all()) {
  const latest = db.select().from(response_items).where(eq(response_items.requirement_id, v.requirement_id)).all().reduce((n, r) => Math.max(n, r.version), 0);
  if (latest !== v.version) continue;
  const text = v.response_text.split(/\n\n/).filter((p) => !/4,900|HITRUST/.test(p)).join("\n\n");
  db.insert(response_items).values({ rfp_id: SGI, requirement_id: v.requirement_id, version: latest + 1, response_text: text, status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: new Date().toISOString() }).run();
}
console.log(`SGI: ${third} questions on Neil, ${third} on Joana, ${questions.length - 2 * third} with no writer; one gate on Lisa.`);
