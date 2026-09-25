import { getDb } from "@/lib/domain/db";
import { labelsCsv } from "@/lib/evals/label-store";

export const dynamic = "force-dynamic";

/** D-116: the labeled pairs as the sheet `scripts/eval-judge.ts --pairs` reads, to commit a labeled set. */
export function GET() {
  return new Response(labelsCsv(getDb()), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="judge-labels.csv"' },
  });
}
