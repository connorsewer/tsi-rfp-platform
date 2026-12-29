import type { Db } from "@/lib/domain/db";
import { destinations, type Destination } from "@/lib/extract/destinations";
import { DESTINATION_WORDS } from "@/lib/extract/destination-words";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { inDocumentOrder, isHeading } from "@/lib/extract/outline";

/**
 * D-531. What goes back to the buyer for each RFP file: the place every question read from that file goes (D-243),
 * in the words the Plan page uses. Lite's Start and Send both read this, so the two screens can never disagree.
 * A file is left out when the facts do not settle it: no questions read from it, questions that go to different
 * places, or a place that is only Signet's suggestion and not one a person set or the RFP's own instructions said.
 */
export function fileReturns(db: Db, rfp_id: string, map: Map<string, Destination> = destinations(db, rfp_id)): Map<string, string> {
  const rows = inDocumentOrder(db, rfp_id).filter((r) => !isHeading(r) && r.kind === "question");
  const fileOf = fileOfRows(db, rfp_id, rows);
  const byFile = new Map<string, Array<Destination | undefined>>();
  for (const r of rows) {
    const file = fileOf.get(r.requirement_id);
    if (!file) continue;
    const places = byFile.get(file);
    if (places) places.push(map.get(r.requirement_id));
    else byFile.set(file, [map.get(r.requirement_id)]);
  }
  const out = new Map<string, string>();
  for (const [file, places] of byFile) {
    const settled = places.every((d) => !!d && (d.from !== "suggested" || d.said));
    const values = new Set(places.map((d) => d?.value));
    if (settled && values.size === 1) out.set(file, DESTINATION_WORDS[places[0]!.value]);
  }
  return out;
}
