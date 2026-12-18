import fs from "node:fs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { inScratchDb } from "./scratch-db";
import { package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { destinations, readPlaces } from "@/lib/extract/destinations";

/**
 * D-248's eval: small RFP outlines with their instruction rows (`evals/places/cases.json`), each read by
 * `readPlaces` in its own in-memory database exactly as an RFP is, and scored on where each question's
 * answer goes by the RFP's own words. Model calls go through the extraction eval's replay gateway, so a
 * re-run costs nothing until the prompt or the cases change (scripts/eval-places.ts records them).
 */

export const PLACES_DIR = "evals/places";
const PLACES = ["word", "spreadsheet", "buyer_form", "portal"] as const;

const CaseSchema = z.strictObject({
  slug: z.string(),
  files: z.array(z.strictObject({ name: z.string(), type: z.string() })),
  rows: z.array(
    z.strictObject({
      key: z.string(),
      kind: z.enum(["heading", "question", "instruction"]),
      label: z.string().optional(),
      text: z.string(),
      response_type: z.enum(["narrative", "pricing", "form"]).optional(),
      /** On a question: where the RFP's words send its answer, or null where they don't say. */
      expect: z.enum(PLACES).nullable().optional(),
    }),
  ),
});
export type PlacesCase = z.infer<typeof CaseSchema>;

export function loadPlaceCases(file = `${PLACES_DIR}/cases.json`): PlacesCase[] {
  return z.strictObject({ note: z.string(), cases: z.array(CaseSchema) }).parse(JSON.parse(fs.readFileSync(file, "utf8"))).cases;
}

export interface PlacesScore {
  questions: number;
  /** Questions whose place by the RFP's words is the labeled one, null included. */
  right: number;
  place_accuracy: number | null;
  /** Questions given a place no instruction states (the planted line and whole-bid delivery among them). */
  false_places: number;
  /** Places the read returned whose quote wasn't in the instruction as written, so the app dropped them. */
  quotes_dropped: number;
  /** Cases whose read has no stored output: the score leaves them out. */
  not_stored: string[];
  misses: string[];
}

/** Builds the case's RFP, runs the read, and returns each question's place by the RFP's words. */
function runOne(c: PlacesCase, gatewayFor: (db: Db) => Pick<AiGateway, "generate">) {
  return inScratchDb((db) => readCase(db, c, gatewayFor));
}

async function readCase(db: Db, c: PlacesCase, gatewayFor: (db: Db) => Pick<AiGateway, "generate">) {
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: c.slug, issuer_name: "Eval", lifecycle_state: "analysis_in_progress" }).returning().get();
  for (const f of c.files) db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: f.name, normalized_display_name: f.name, captured_by: "eval", storage_reference: f.name, document_type: f.type }).run();
  const ids = new Map<string, string>();
  c.rows.forEach((r, i) => {
    const row = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: i, category: "other", kind: r.kind, heading_level: r.kind === "heading" ? 1 : null, mandatory_level: "mandatory", source_label: r.label ?? null, response_type: r.response_type ?? "narrative", requirement_text: r.text, normalized_requirement: r.text.toLowerCase() })
      .returning()
      .get();
    ids.set(r.key, row.requirement_id);
  });
  const read = await readPlaces(db, gatewayFor(db), rfp.rfp_id, `places-eval-${c.slug}`);
  const map = destinations(db, rfp.rfp_id);
  const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirements.places_read")).get();
  const dropped = Number((event?.metadata as { dropped?: number } | undefined)?.dropped ?? 0);
  const got = new Map(c.rows.filter((r) => r.kind === "question").map((r) => [r.key, map.get(ids.get(r.key)!)] as const));
  return { read, got, dropped };
}

export async function runPlacesEval(cases: PlacesCase[], gatewayFor: (db: Db) => Pick<AiGateway, "generate">): Promise<PlacesScore> {
  const s: PlacesScore = { questions: 0, right: 0, place_accuracy: null, false_places: 0, quotes_dropped: 0, not_stored: [], misses: [] };
  for (const c of cases) {
    const { read, got, dropped } = await runOne(c, gatewayFor);
    // The replay gateway answers a read it has no stored output for as not run.
    if (read.status === "failed" || read.ai_run_id?.startsWith("missing-") || read.ai_run_id?.startsWith("over-cap-")) {
      s.not_stored.push(c.slug);
      continue;
    }
    s.quotes_dropped += dropped;
    for (const r of c.rows.filter((x) => x.kind === "question")) {
      const d = got.get(r.key);
      const said = d?.from === "suggested" && d.said ? d.value : null;
      const want = r.expect ?? null;
      s.questions++;
      if (said === want) s.right++;
      else s.misses.push(`${c.slug} ${r.label ?? r.key}: expected ${want ?? "no place"}, read ${said ?? "no place"}`);
      if (said && !want) s.false_places++;
    }
  }
  s.place_accuracy = s.questions ? s.right / s.questions : null;
  return s;
}
