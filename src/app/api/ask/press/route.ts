import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { pressGate, press } from "@/lib/actions/cards";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { principalFromRequest } from "@/lib/actions/server";
import { gateway } from "@/lib/ai-gateway/index";
import { askActsOn } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { checkInBackground } from "@/lib/draft/check-answer";
import { touchedFacts } from "@/lib/facts/fact-home";
import { touchedEntries } from "@/lib/library/change-home";

export const dynamic = "force-dynamic";

const Press = z.object({
  card_id: z.string().min(1),
  decision: z.enum(["accepted", "rejected", "fresh"]),
  edits: z.record(z.string(), z.unknown()).optional(),
  seen_version: z.number().int().min(0).optional(),
});

/** The status a press's refusal is sent with: who may press, a card that moved on or was decided, an input the act can't take, words TSI may not say. */
const STATUS: Record<ActionRefusal["code"], number> = { invalid_input: 400, signed_out: 401, read_only: 403, super_admin: 403, operator: 403, not_allowed: 403, on_the_line: 403, rfp_closed: 409, moved_on: 409, stale_card: 409, blocked_claim: 422, over_allowance: 429 };

/**
 * WO-ask step 0b (H2). Every press on an Ask card comes here, "Make a fresh card" included (audit B5), and only while Ask may act
 * (`askActsOn`, step 2): a press writes, so Ask on to read is not enough. The proxy has already refused a cross-site request; this takes JSON only, gates
 * the person as the card's act needs, and hands the press to `press`, which reads the card again
 * before anything runs. Every refusal has the one shape and its status.
 */
export async function POST(request: NextRequest) {
  if (!askActsOn()) return NextResponse.json(refusal("ask_acts_route_off"), { status: 404 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "press" }), { status: 415 });
  const body = Press.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refusal("request_shape", { says: "A press names its card and whether it was accepted or rejected." }), { status: 400 });

  const db = getDb();
  const who = await principalFromRequest(pressGate(db, body.data.card_id), "press");
  if (!who.ok) return NextResponse.json(who, { status: STATUS[who.code] ?? 403 });

  const result = await press(db, { ...who.principal, via: "ask" }, body.data);
  let placed: { touched?: ReturnType<typeof touchedEntries>; facts?: ReturnType<typeof touchedFacts> } = {};
  if (result.ok) {
    for (const path of result.refresh) revalidatePath(path, "layout");
    // An accepted answer is a new version: the checks read it, as after any edit, and the review asks where a change to library words or a registry figure lives (Writer view W2).
    if (result.version && result.target?.target_type === "response_item") {
      const latest = currentResponse(db, result.target.target_id);
      if (latest) checkInBackground(db, gateway, latest.response_item_id);
      const deciding = { ids: [who.principal.person_id, who.principal.actor_id], role: who.principal.role };
      const touched = touchedEntries(db, body.data.card_id, deciding);
      const facts = touchedFacts(db, body.data.card_id, deciding);
      placed = { ...(touched.length ? { touched } : {}), ...(facts.length ? { facts } : {}) };
    }
  }
  return NextResponse.json({ ...result, ...placed }, { status: result.ok ? 200 : STATUS[result.code], headers: { "Cache-Control": "no-store" } });
}
