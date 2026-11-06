/**
 * D-395 shots only (not part of the app). Run on the browser checks' database after their seed and after
 * seed-requirements-redesign-shots.ts, so FAU's Gates view has gates in two files, one twin pair across files,
 * a group whose gates are all decided (the dialog's empty state) and gates in several groups. Nothing calls a model.
 *
 *   DATABASE_PATH=<e2e db> npx tsx scripts/seed-gates-download-shots.ts
 */
import { and, eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { decideGate } from "@/lib/extract/gates";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("FAU College of Medicine"))!;
const gates = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp.rfp_id)).all();
const rowOf = (id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;
const insurance = gates.filter((g) => g.gate_category === "insurance");
const licensing = gates.filter((g) => g.gate_category === "licensing");

// One licensing gate in the ITN says exactly what C.1 says: the twin pair across two files.
const c1 = rowOf(insurance[0].requirement_id);
db.update(requirements).set({ requirement_text: c1.requirement_text }).where(eq(requirements.requirement_id, licensing[0].requirement_id)).run();
db.update(requirement_gates).set({ gate_category: "insurance" }).where(eq(requirement_gates.gate_id, licensing[0].gate_id)).run();
// One gate to Finance and one to HR, so the group track has several counts.
db.update(requirement_gates).set({ gate_category: "pricing" }).where(eq(requirement_gates.gate_id, licensing[1].gate_id)).run();
db.update(requirement_gates).set({ gate_category: "staffing" }).where(eq(requirement_gates.gate_id, insurance[2].gate_id)).run();
// IT: one gate, already decided, so Open with IT shows the dialog's empty state.
db.update(requirement_gates).set({ gate_category: "data security" }).where(and(eq(requirement_gates.gate_id, licensing[2].gate_id))).run();
const decided = decideGate(db, { gate_id: licensing[2].gate_id, final_disposition: "pass", decided_by: "nikki.parker", notes: "Shots." });
if (!decided.ok) throw new Error(decided.error);
console.log(`Gates on FAU: ${gates.length}, one twin pair, one decided.`);
