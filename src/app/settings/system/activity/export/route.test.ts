import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const gate = vi.hoisted(() => ({ ok: true }));
vi.mock("@/lib/shell/me", () => ({
  superAdmin: async () => (gate.ok ? { ok: true, me: { actorId: "connor.laughlin" } } : { ok: false, code: "super_admin", message: "Only a super admin can make this change." }),
}));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { getDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { GET } from "./route";

const get = (q: string) => GET(new Request(`http://localhost/settings/system/activity/export${q}`));

describe("/settings/system/activity/export (G-10b)", () => {
  beforeEach(() => {
    gate.ok = true;
  });

  it("is not there for anyone but a super admin", async () => {
    gate.ok = false;
    const res = await get("");
    expect(res.status).toBe(404);
    expect(await res.text()).not.toMatch(/event/);
  });

  it("downloads the filtered set and puts the download on the record", async () => {
    const db = getDb();
    recordEvent(db, { correlation_id: "a", event_type: "account.signed_in", actor_type: "user", actor_id: "nikki.parker" });
    recordEvent(db, { correlation_id: "b", event_type: "backup.ran", actor_type: "system", actor_id: "backup" });
    const csv = await get("?family=backup");
    expect(csv.headers.get("content-type")).toMatch(/text\/csv/);
    expect(csv.headers.get("content-disposition")).toMatch(/attachment; filename="activity-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = (await csv.text()).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("backup.ran");

    const json = (await (await get("?actor=nikki.parker&format=json")).json()) as { events: { event_type: string }[]; capped: boolean; filters: Record<string, unknown> };
    expect(json.events.map((e) => e.event_type)).toEqual(["account.signed_in"]);
    expect(json.filters).toMatchObject({ actor: "nikki.parker" });

    const recorded = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "activity.exported")).all();
    expect(recorded.map((e) => [e.actor_id, (e.metadata as { format: string }).format, (e.metadata as { events: number }).events])).toEqual([
      ["connor.laughlin", "csv", 1],
      ["connor.laughlin", "json", 1],
    ]);
  });
});
