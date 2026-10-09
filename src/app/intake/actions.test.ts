import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

// G-08 review M1: routing to someone new can't add a row carrying the operator's address.
const state = vi.hoisted(() => ({ db: null as unknown as Db, me: null as null | { personId: string; actorId: string; name: string; email: string | null; role: string } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "t" }) }), headers: async () => ({ get: () => null }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => ({ ...(await orig<typeof import("@/lib/domain/db")>()), getDb: () => state.db }));
vi.mock("@/lib/today/acts", () => ({ openActs: () => [] }));
vi.mock("@/lib/auth/accounts", () => ({ sessionPerson: () => state.me }));

import { review } from "./actions";
import { NEW_PERSON } from "@/lib/intake/outcomes";

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

describe("routing an intake item to someone new (G-08)", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("OPERATOR_EMAILS", "connor@example.com");
    state.db = openDb(":memory:");
    const nikki = state.db.insert(S.people).values({ name: "Nikki Parker", email: "nikki@example.com" }).returning().get();
    state.db.insert(S.people).values({ name: "Connor Laughlin", email: "connor@example.com" }).run();
    state.me = { personId: nikki.person_id, actorId: "a-nikki", name: "Nikki Parker", email: nikki.email, role: "super_admin" };
  });

  it("refuses a super admin who isn't the operator a new row with the operator's address, and adds nobody", async () => {
    const before = state.db.select().from(S.people).all().length;
    const r = await review(form({ intake_event_id: "ie-1", review_outcome: "routed", routed_to: NEW_PERSON, new_name: "Imposter", new_email: " Connor@Example.com" }));
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("Only Connor Laughlin can change this") });
    expect(state.db.select().from(S.people).all().length).toBe(before);
  });
});
