import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";

// WO-ask step 0b (H2): every press comes through one endpoint, for the person at the card.
const jar = vi.hoisted(() => ({ refreshed: [] as string[], checked: [] as string[] }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => jar.refreshed.push(path) }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});
vi.mock("@/lib/draft/check-answer", () => ({ checkInBackground: (_db: unknown, _g: unknown, id: string) => jar.checked.push(id) }));

import { batch, propose } from "@/lib/changes/proposed";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { POST } from "./route";

const post = (body: unknown, type = "application/json") =>
  POST(new NextRequest("http://localhost/api/ask/press", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) }));

function change() {
  const db = getDb();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Press", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).run();
  const batch_id = propose(db, {
    rfp_id,
    source: "chat",
    actor_id: "joanna.neal",
    proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1, proposed_text: "We use role-based access control." }],
  });
  return { rfp_id, card_id: batch(db, batch_id)[0].proposed_change_id };
}

describe("POST /api/ask/press", () => {
  beforeEach(() => {
    jar.refreshed = [];
    jar.checked = [];
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("takes JSON only, naming the card and the decision", async () => {
    expect((await post("card_id=x&decision=accepted", "application/x-www-form-urlencoded")).status).toBe(415);
    const bad = await post({ card_id: "x", decision: "maybe" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("refuses a request with nobody signed in, in the one shape", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const r = await post({ card_id: change().card_id, decision: "accepted" });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ ok: false, code: "signed_out" });
  });

  it("presses for the person, via Ask, refreshes the RFP and checks the new version", async () => {
    const { rfp_id, card_id } = change();
    const r = await post({ card_id, decision: "accepted", edits: { text: "We use role-based access control (RBAC)." } });
    expect(await r.json()).toMatchObject({ ok: true, version: 2 });
    expect(jar.refreshed).toEqual([`/rfps/${rfp_id}`]);
    expect(jar.checked).toHaveLength(1);
    const accepted = getDb().select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposed_change.accepted")).get();
    expect(accepted?.metadata).toMatchObject({ via: "ask", edited: true });
    expect(await (await post({ card_id, decision: "accepted" })).json()).toMatchObject({ ok: false, code: "stale_card" });
  });
});
