import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmField } from "@/lib/extract/confirm";
import { fieldsView } from "@/lib/extract/fields-view";
import { submissionChecklist } from "@/lib/export/submission";
import { rfpFrame } from "@/lib/rfp/frame";

/**
 * The health check's fact parity (Connor 10-21). One fact shown on several pages is read from one
 * place, and this spec walks it through its states so a page that starts reading it its own way fails
 * here before a person sees two answers (X-1: Fields said "confirmed" while the checklist said not).
 */
const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "RIHCA", issuer_name: "RIHCA", entity: "TSI", submission_deadline: "2026-11-03T22:00:00.000Z", submission_timezone: "America/New_York" }).returning().get();
  const due = db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "submission_deadline", extracted_value: "2026-11-03 17:00", normalized_value: "2026-11-03 17:00", confidence: 0.9, status: "found" }).returning().get();
  return { db, rfp, due };
}

/** Whether each page says a person stands behind the deadline. */
function deadlineSaysConfirmed(db: ReturnType<typeof openDb>, rfp_id: string) {
  return {
    fields: fieldsView(db, rfp_id).find((f) => f.name === "submission_deadline")?.status === "human_confirmed",
    checklist: submissionChecklist(db, rfp_id).find((i) => i.key === "deadline_confirmed")?.ok === true,
    header: rfpFrame(db, rfp_id)!.deadlineConfirmed,
  };
}

describe("fact parity: the submission deadline's confirmation", () => {
  it("reads the same on Fields, the submission checklist and the RFP header at every step", () => {
    const { db, rfp, due } = seed();
    expect(deadlineSaysConfirmed(db, rfp.rfp_id)).toEqual({ fields: false, checklist: false, header: false });
    confirmField(db, { extracted_field_id: due.extracted_field_id, human_value: "2026-11-03 17:00", confirmed_by: NIKKI });
    expect(deadlineSaysConfirmed(db, rfp.rfp_id)).toEqual({ fields: true, checklist: true, header: true });
    // A later write nobody made (a CRM import) moves the date: nobody stands behind the new one, anywhere.
    db.update(S.rfp_opportunities).set({ submission_deadline: "2026-11-04T22:00:00.000Z" }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(deadlineSaysConfirmed(db, rfp.rfp_id)).toEqual({ fields: false, checklist: false, header: false });
  });
});
