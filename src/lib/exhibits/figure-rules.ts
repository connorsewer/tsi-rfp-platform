import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { exhibit_versions, requirements } from "@/lib/domain/schema";
import { labelFixer } from "@/lib/rfp/source-label";
import { figureIds } from "./figures";
import { exhibitRow, kindOf } from "./read";

/**
 * D-459. The one rule set for a picture in an answer, held wherever an answer's text is saved: an
 * edit by a person, an agent or an expert's link, a change accepted from Word or Ask, and the picture
 * acts. It reads the tables only, so `review/states.ts` can call it without the exhibit acts.
 */

/** Why one exhibit can't go inside this answer, or null. */
export function pictureRefusal(db: Db, rfp_id: string, req: { requirement_id: string; label: string }, exhibit_id: string): string | null {
  const e = exhibitRow(db, rfp_id, exhibit_id);
  if (!e || e.taken_off_at) return "That picture is not on this RFP any more. Reload and try again.";
  const v = db.select({ name: exhibit_versions.name, mime: exhibit_versions.mime }).from(exhibit_versions).where(eq(exhibit_versions.version_id, e.version_id)).get();
  const name = v?.name ?? "the exhibit";
  if (kindOf(v?.mime ?? "") !== "image") return `${name} is not a picture. Only a PNG or JPEG goes inside an answer; tie it as an exhibit instead.`;
  const type = db.select({ t: requirements.response_type }).from(requirements).where(eq(requirements.requirement_id, req.requirement_id)).get()?.t;
  if (type === "file_upload") return `${req.label} takes a file, not words. Tie ${name} to it instead.`;
  return null;
}

/**
 * Why an answer's new text can't be saved for its pictures, or null. A picture the answer already
 * had stays as it is; each one new to it must be a picture on the answer's RFP; each shows once.
 */
export function figuresRefusal(db: Db, input: { requirement_id: string; before: string; after: string }): string | null {
  const ids = figureIds(input.after);
  if (!ids.length) return null;
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) return "A picture can stand in an answer only once. Take out the second one and save again.";
  const had = new Set(figureIds(input.before));
  if (ids.every((id) => had.has(id))) return null;
  const r = db.select({ rfp_id: requirements.rfp_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!r) return "That requirement is not on this RFP. Reload and try again.";
  const req = { requirement_id: input.requirement_id, label: labelFixer(db, r.rfp_id)(r.label) ?? `#${r.ordinal + 1}` };
  for (const id of ids) {
    if (had.has(id)) continue;
    const refused = pictureRefusal(db, r.rfp_id, req, id);
    if (refused) return refused;
  }
  return null;
}
