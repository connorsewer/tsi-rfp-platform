import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { pressGate, press } from "@/lib/actions/cards";
import { refuse } from "@/lib/actions/refusal";
import { principalFromRequest } from "@/lib/actions/server";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { checkInBackground } from "@/lib/draft/check-answer";

export const dynamic = "force-dynamic";

const Press = z.object({
  card_id: z.string().min(1),
  decision: z.enum(["accepted", "rejected"]),
  edits: z.record(z.string(), z.unknown()).optional(),
});

/**
 * WO-ask step 0b (H2). Every press on an Ask card comes here. The proxy has already refused a
 * cross-site request; this takes JSON only, gates the person as the card's act needs, and hands
 * the press to `press`, which reads the card again before anything runs.
 */
export async function POST(request: NextRequest) {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refuse("invalid_input", "Send the press as JSON."), { status: 415 });
  const body = Press.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refuse("invalid_input", "A press names its card and whether it was accepted or rejected."), { status: 400 });

  const db = getDb();
  const who = await principalFromRequest(pressGate(db, body.data.card_id), "press");
  if (!who.ok) return NextResponse.json(who, { status: 403 });

  const result = await press(db, { ...who.principal, via: "ask" }, body.data);
  if (result.ok) {
    for (const path of result.refresh) revalidatePath(path, "layout");
    // An accepted answer is a new version: the checks read it, as after any edit.
    if (result.version && result.target?.target_type === "response_item") {
      const latest = currentResponse(db, result.target.target_id);
      if (latest) checkInBackground(db, gateway, latest.response_item_id);
    }
  }
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
