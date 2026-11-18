import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";

/** A question as the app names it: its own label, or its place in the RFP ("#40") when the RFP gave it none. */
export function answerName(db: Db, requirement_id: string): string {
  const q = db.select({ label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return q ? (q.label ?? `#${q.ordinal + 1}`) : "an answer";
}
