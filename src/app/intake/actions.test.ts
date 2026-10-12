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

import { addRoutePerson, review } from "./actions";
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
    const r = await addRoutePerson("Imposter", " Connor@Example.com");
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("Only Connor Laughlin can change this") });
    expect(state.db.select().from(S.people).all().length).toBe(before);
  });

  // WO-ask, slice D: adding someone new is a super admin's own act, never part of recording the outcome.
  it("adds someone new only for a super admin, and the outcome never adds anyone", async () => {
    state.me = { ...state.me!, role: "writer" };
    const before = state.db.select().from(S.people).all().length;
    expect(await addRoutePerson("Pat Lee", "pat@example.com")).toMatchObject({ ok: false, error: expect.stringContaining("Only a super admin can add someone new") });
    const item = state.db.insert(S.intake_events).values({ source_channel: "shared_mailbox", subject_line: "RFP for claims" }).returning().get();
    expect(await review(form({ intake_event_id: item.intake_event_id, review_outcome: "routed", routed_to: NEW_PERSON, new_name: "Pat Lee", new_email: "pat@example.com" }))).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("isn't on People") });
    expect(state.db.select().from(S.people).all().length).toBe(before);
    state.me = { ...state.me!, role: "super_admin" };
    const added = await addRoutePerson("Pat Lee", "pat@example.com");
    expect(added).toMatchObject({ ok: true, person_id: expect.any(String) });
  });
});
