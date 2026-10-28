import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { rfp_opportunities, tasks } from "@/lib/domain/schema";

// A page's button reaches a definition through `serverAction`, under the same gates as before.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string>, refreshed: [] as string[] }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name in jar.cookies ? { name, value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => jar.refreshed.push(path) }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { getDb } from "@/lib/domain/db";
import { isActionRefusal } from "./refusal";
import { serverAction } from "./server";

const addTask = serverAction("plan_add_task", (rfp_id: string, title: string, due: string) => ({ rfp_id, title, due }));
const confirmList = serverAction("rfp_requirements_confirm", (rfp_id: string, package_item_id: string) => ({ rfp_id, package_item_id }));
const setQuestions = serverAction("plan_set_kickoff_questions", (_rfp_id: string, questions: { id: string | null; text: string }[]) => ({ questions }));

function rfp(lifecycle_state: "drafting" | "won_closed") {
  return getDb().insert(rfp_opportunities).values({ rfp_name: "Server test", issuer_name: "Issuer", lifecycle_state, submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get().rfp_id;
}

describe("serverAction", () => {
  beforeEach(() => {
    jar.cookies = {};
    jar.refreshed = [];
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("runs the definition for the person at the button, and refreshes the RFP", async () => {
    const rfp_id = rfp("drafting");
    expect(await addTask(rfp_id, "Book the courier", "2026-11-18")).toEqual({ ok: true, message: "Task added." });
    expect(getDb().select().from(tasks).where(eq(tasks.rfp_id, rfp_id)).all()).toHaveLength(1);
    expect(jar.refreshed).toEqual([`/rfps/${rfp_id}`]);
  });

  it("refuses a closed RFP from the button too", async () => {
    const rfp_id = rfp("won_closed");
    const r = await addTask(rfp_id, "Book the courier", "2026-11-18");
    expect(r).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(isActionRefusal(r)).toBe(true);
    expect(jar.refreshed).toEqual([]);
  });

  it("sends no fresh page when the act itself refuses, so a filter picked meanwhile stays (#816)", async () => {
    const r = await confirmList(rfp("drafting"), "no-such-file");
    expect(r).toMatchObject({ ok: false });
    expect(isActionRefusal(r)).toBe(true);
    expect(jar.refreshed).toEqual([]);
  });

  it("keeps the request gate's refusal, so a viewer reads the same words as before", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const r = await addTask(rfp("drafting"), "Book the courier", "2026-11-18");
    expect(r).toMatchObject({ ok: false, code: "signed_out" });
    expect(isActionRefusal(r)).toBe(true);
  });

  it("still asks for the admin password on a super admin act, in the one shape", async () => {
    vi.stubEnv("ADMIN_PASSWORD", "hunter2");
    const r = await setQuestions("r-1", [{ id: null, text: "Who decides?" }]);
    expect(r).toMatchObject({ ok: false, code: "super_admin", admin: true });
    expect(isActionRefusal(r)).toBe(true);
  });
});
