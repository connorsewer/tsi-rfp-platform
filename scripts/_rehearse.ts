process.loadEnvFile?.(".env");
import { eq, like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { gateway } from "@/lib/ai-gateway/index";
import { runExtraction } from "@/lib/extract/run";
const db = openDb();
const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get()!;
const t0 = Date.now();
runExtraction(db, gateway, rfp.rfp_id, `rehearsal-1-extract-${Date.now()}`).then((r) => {
  console.log("EXTRACTION", r.ok, r.reason ?? "", JSON.stringify({ fields: r.metadata?.fields_written, conflicting: r.metadata?.conflicting, reqs: r.requirements?.requirements_written, kinds: r.requirements?.by_kind, noise: r.requirements?.noise_dropped, gates: r.gates?.gates_written, cost: r.cost_usd.toFixed(4), seconds: Math.round((Date.now() - t0) / 1000) }));
  const row = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
  console.log("STATE", row.lifecycle_state, "deadline", row.submission_deadline);
});
