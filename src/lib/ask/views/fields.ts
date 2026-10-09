import { eq } from "drizzle-orm";
import { chainStatus } from "@/lib/chain/status";
import { packageRead } from "@/lib/chain/status-words";
import { rfp_opportunities } from "@/lib/domain/schema";
import { fieldsView, type FieldView } from "@/lib/extract/fields-view";
import { clipAtWord } from "@/lib/text/clip";
import { fieldLabel } from "@/lib/today/fields";
import { outside } from "../untrusted";
import { defineView } from "../view";

const TO_SETTLE = new Set(["conflicting", "ambiguous"]);

/**
 * Triage › Fields: each field read from the package, its value and where it stands, the passages
 * it came from, and whether a read of the files is running or stopped. What the reader took from
 * the package is the buyer's, and so is its note on a field, which is made of it. A confirmed value
 * is marked too: the form a person confirms in starts from the package's value, so it usually
 * carries it as read.
 */
export const fieldsPageView = defineView({
  route: "/rfps/[rfp_id]/extraction",
  title: "Fields",
  read: ({ db, principal, params }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const fields = fieldsView(db, rfp_id);
    // A5-08: the read's status is the stage bar line's, as the page shows it.
    const read = packageRead(chainStatus(db, rfp_id, principal.actor_id, new Date(), []));
    const missing = fields.filter((f) => f.status === "missing");
    const field = (f: FieldView) => {
      const value = f.confirmed ?? f.normalized ?? f.extracted;
      return {
        id: f.id,
        field: fieldLabel(f.name),
        value: outside("buyer_file", value),
        // What the package said, when the value shown differs from it.
        as_read: f.extracted !== value ? outside("buyer_file", f.extracted) : null,
        status: f.status,
        // Once a person confirmed the value, the model's confidence says nothing more.
        confidence: f.status === "human_confirmed" ? null : f.confidence,
        confirmed: f.confirmed !== null ? { by: f.confirmed_by, at: f.confirmed_at } : null,
        note: outside("buyer_file", f.notes),
        sources: f.citations.map((c) => ({ where: outside("buyer_file", c.label), excerpt: outside("buyer_file", c.excerpt && clipAtWord(c.excerpt, 240)) })),
      };
    };
    return {
      reading: read ? { step: read.name, status: read.status, message: read.message } : null,
      found: fields.length - missing.length,
      of: fields.length,
      confirmed: fields.filter((f) => f.status === "human_confirmed").length,
      to_settle: fields.filter((f) => TO_SETTLE.has(f.status)).length,
      fields: fields.filter((f) => f.status !== "missing").map(field),
      not_in_the_package: missing.map((f) => fieldLabel(f.name)),
    };
  },
});
