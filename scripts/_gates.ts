process.loadEnvFile?.(".env");
import { like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { gateway } from "@/lib/ai-gateway/index";
import { assessGates } from "@/lib/extract/gates";
const db = openDb();
const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get()!;
assessGates(db, gateway, rfp.rfp_id, `rehearsal-1-gates-${Date.now()}`).then((r) => console.log("GATES", JSON.stringify(r)));
