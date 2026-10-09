import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

// Oversight low on #419: the go/no-go Word copy follows the other Word routes, writers and super admins only.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies[name] ? { value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { acceptInvite, invite, type Role } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { WORD_IS_WRITERS } from "@/lib/export/takes-word";
import { EXPORTED, makeGoNoGo } from "@/lib/go-no-go/store";
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { GET } from "./route";

let n = 0;
function signIn(role: Role) {
  const db = getDb();
  const person = db.insert(S.people).values({ name: `Person ${++n}`, email: `gng${n}@example.com` }).returning().get();
  const invited = invite(db, { person_id: person.person_id, role, actor_id: "connor.laughlin" });
  jar.cookies[SESSION_COOKIE] = acceptInvite(db, { token: invited.token!, password: "a long enough password" }).session!;
}

function summary() {
  const db = getDb();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Patient billing", issuer_name: "Unity Health", lifecycle_state: "decision_pending" }).returning().get().rfp_id;
  db.insert(S.triage_decision_packages)
    .values({
      rfp_id,
      version: 1,
      package_completeness_summary: "Complete.",
      executive_summary: "Uncited.",
      gate_summary: { classification: "pass_candidate", blockers: [], conditions: [] },
      attractiveness_summary: { level: "high", positive_factors: [], concerns: [] },
      delivery_feasibility_summary: { level: "moderate", factors: [], days_remaining: 10 },
      risk_summary: { level: "low", risks: [] },
      missing_information: [],
      recommended_decision: "pursue",
      recommended_support_tier: "standard",
      recommendation_confidence: 0.85,
      material_assumptions: [],
      required_decision_owner_id: "nikki.parker",
      decision_due_at: "2026-10-10T12:00:00.000Z",
      generated_at: "2026-10-08T12:00:00.000Z",
    })
    .run();
  const made = makeGoNoGo(db, { rfp_id, actor_id: "neil.brooks" });
  if (!made.ok) throw new Error("not made");
  return { rfp_id, version: made.version };
}

const file = (rfp_id: string, query = "") => GET(new Request(`http://localhost/rfps/${rfp_id}/decision/summary/file${query}`), { params: Promise.resolve({ rfp_id }) } as never);
const exports = (rfp_id: string) => getDb().select().from(S.workflow_events).where(eq(S.workflow_events.event_type, EXPORTED)).all().filter((e) => e.rfp_id === rfp_id);

describe("the go/no-go Word route", () => {
  beforeEach(() => {
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("refuses a viewer in the app's words and records nothing", async () => {
    const { rfp_id } = summary();
    signIn("viewer");
    const r = await file(rfp_id);
    expect(r.status).toBe(403);
    expect(await r.text()).toBe(WORD_IS_WRITERS);
    expect(exports(rfp_id)).toHaveLength(0);
  });

  it("gives a writer the named version and records its sequence, hash and summary version", async () => {
    const { rfp_id, version } = summary();
    signIn("writer");
    const r = await file(rfp_id, `?v=${version.sequence}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toContain("Go-no-go summary - Patient billing.docx");
    const [event] = exports(rfp_id);
    expect(event!.metadata).toMatchObject({ sequence: version.sequence, hash: version.hash, format: "docx", summary_version: version.summary.version });
    expect((await file(rfp_id, "?v=nope")).status).toBe(400);
    expect((await file(rfp_id, "?v=999999")).status).toBe(404);
  });
});
