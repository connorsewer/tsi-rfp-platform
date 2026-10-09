import { beforeEach, describe, expect, it, vi } from "vitest";
import { like } from "drizzle-orm";

// Oversight on #393: the filled workbook carries every approved answer, so it follows the Word copies' rule.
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
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { GET } from "./route";

const WORKBOOK_IS_WRITERS = "The filled workbook is for the people who write the answers. You can read every answer on the Draft page.";

let n = 0;
function signIn(role: Role) {
  const db = getDb();
  const person = db.insert(S.people).values({ name: `Person ${++n}`, email: `person${n}@example.com` }).returning().get();
  const invited = invite(db, { person_id: person.person_id, role, actor_id: "connor.laughlin" });
  jar.cookies[SESSION_COOKIE] = acceptInvite(db, { token: invited.token!, password: "a long enough password" }).session!;
}

const rfp = () => getDb().insert(S.rfp_opportunities).values({ rfp_name: "Workbook", issuer_name: "Issuer" }).returning().get().rfp_id;
const workbook = (rfp_id: string) => GET(new Request(`http://localhost/rfps/${rfp_id}/export/questionnaire/nope`), { params: Promise.resolve({ rfp_id, package_item_id: "nope" }) } as never);
const exports = () => getDb().select().from(S.workflow_events).where(like(S.workflow_events.event_type, "export.%")).all();

describe("the filled questionnaire download", () => {
  beforeEach(() => {
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("refuses a viewer in the app's words and records no export", async () => {
    const rfp_id = rfp();
    signIn("viewer");
    const before = exports().length;
    const r = await workbook(rfp_id);
    expect(r.status).toBe(403);
    expect(await r.text()).toBe(WORKBOOK_IS_WRITERS);
    expect(exports()).toHaveLength(before);
  });

  it("asks someone signed out to sign in", async () => {
    const r = await workbook(rfp());
    expect(r.status).toBe(401);
  });

  it("lets a writer past the gate to the workbook's own answer", async () => {
    const rfp_id = rfp();
    signIn("writer");
    const r = await workbook(rfp_id);
    expect(r.status).toBe(404);
    expect(await r.text()).not.toBe(WORKBOOK_IS_WRITERS);
  });
});
