import { getDb } from "@/lib/domain/db";
import { latestMeasurement } from "@/lib/evals/label-store";

export const dynamic = "force-dynamic";

/** D-116: the latest measurement's reads, committed as evals/judge/reads.json so CI scores them (scripts/eval-ci.ts). */
export function GET() {
  const m = latestMeasurement(getDb());
  if (!m?.reads) return new Response("Measure first.", { status: 404 });
  return new Response(JSON.stringify({ measured_at: m.at, accept: m.accept, score: m.score, reads: m.reads }, null, 2), {
    headers: { "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="reads.json"' },
  });
}
