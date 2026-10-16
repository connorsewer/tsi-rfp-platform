import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { required_artifacts, requirements } from "@/lib/domain/schema";
import { exhibitPlaces } from "@/lib/exhibits/exhibit-place";
import { destinations, leavesWord, toConfirm, type Destination } from "@/lib/extract/destinations";
import { REMOVED_STATUS } from "@/lib/extract/outline";

/**
 * D-250. Export by place: which questions go out where, so Submit › Export can list a file per place
 * (our Word response, the buyer's spreadsheet, filled in place or after Word, the buyer's form, the
 * buyer's portal) and the exhibits we upload apart from the Word appendices.
 */
export interface ExportPlaces {
  /** Questions the Word documents leave out: a person sent them somewhere else. */
  leftOut: number;
  /** Questions worked in Word, then filled into the buyer's spreadsheet. */
  viaWord: string[];
  /** Questions whose answers go in the buyer's portal, suggested or set. */
  portal: string[];
  /** Questions whose answers go on the buyer's own form. */
  forms: number;
  /** Suggestions that send an answer somewhere other than Word, nobody having confirmed them. */
  toConfirm: number;
  /** Exhibits with the bid we upload separately, by name. */
  uploads: Array<{ id: string; name: string; suggested: boolean }>;
}

export function exportPlaces(db: Db, rfp_id: string, map: Map<string, Destination> = destinations(db, rfp_id)): ExportPlaces {
  const questions = db
    .select({ id: requirements.requirement_id, kind: requirements.kind, status: requirements.status })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.kind === "question" && r.status !== REMOVED_STATUS);
  const of = (v: Destination["value"]) => questions.filter((q) => map.get(q.id)?.value === v).map((q) => q.id);
  const places = exhibitPlaces(db, rfp_id, { places: map });
  const names = new Map(
    db
      .select({ id: required_artifacts.required_artifact_id, name: required_artifacts.name, timing: required_artifacts.timing })
      .from(required_artifacts)
      .where(eq(required_artifacts.rfp_id, rfp_id))
      .all()
      .map((a) => [a.id, a] as const),
  );
  const uploads = [...places]
    .filter(([id, p]) => p.value === "upload" && (names.get(id)?.timing ?? "with_bid") === "with_bid")
    .map(([id, p]) => ({ id, name: names.get(id)!.name.trim(), suggested: p.from === "suggested" }));
  return {
    leftOut: questions.filter((q) => leavesWord(map.get(q.id))).length,
    viaWord: of("spreadsheet_via_word"),
    portal: of("portal"),
    forms: of("buyer_form").length,
    toConfirm: toConfirm(map),
    uploads,
  };
}
