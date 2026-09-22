process.loadEnvFile?.(".env");
import { like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { gateway } from "@/lib/ai-gateway/index";
import { runInventory } from "@/lib/ingest/inventory";
import { runExtraction } from "@/lib/extract/run";
const db = openDb();
const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get()!;
(async () => {
  const t0 = Date.now();
  const inv = await runInventory(gateway, db, rfp.rfp_id, `rehearsal-1-inventory-${Date.now()}`);
  console.log("INVENTORY", JSON.stringify(inv), Math.round((Date.now() - t0) / 1000), "s");
  const r = await runExtraction(db, gateway, rfp.rfp_id, `rehearsal-1-extract2-${Date.now()}`);
  console.log("EXTRACTION", r.ok, r.reason ?? "", JSON.stringify({ fields: r.metadata?.fields_written, reqs: r.requirements?.requirements_written, kinds: r.requirements?.by_kind, noise: r.requirements?.noise_dropped, slots: r.requirements?.answer_slots_set, gates: r.gates?.gates_written, cost: r.cost_usd.toFixed(4), seconds: Math.round((Date.now() - t0) / 1000) }));
})();
