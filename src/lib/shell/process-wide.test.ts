import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";

type Copy = {
  values: typeof import("@/lib/policy/values");
  page: typeof import("@/lib/policy/policy-page");
  spend: typeof import("@/lib/ai-gateway/spend");
  teamZone: typeof import("@/lib/time/team-zone");
  zone: typeof import("@/lib/time/zone");
  crm: typeof import("@/lib/crm/sync");
};

/** A fresh copy of every module, as Next gives the start-up bundle, the API routes and the pages each their own. */
async function copy(): Promise<Copy> {
  vi.resetModules();
  return {
    values: await import("@/lib/policy/values"),
    page: await import("@/lib/policy/policy-page"),
    spend: await import("@/lib/ai-gateway/spend"),
    teamZone: await import("@/lib/time/team-zone"),
    zone: await import("@/lib/time/zone"),
    crm: await import("@/lib/crm/sync"),
  };
}

const PATH = "spend.super_admin_usd";
let undo: (() => void) | null = null;

afterEach(() => {
  undo?.();
  undo = null;
});

describe("one value per server process (D-436)", () => {
  it("a Policy change made in the pages' copy is the number Ask's spend check uses in the API routes' copy", async () => {
    const db = openDb(":memory:");
    const pages = await copy();
    const api = await copy();
    expect(pages.values).not.toBe(api.values);
    const before = api.spend.allowanceFor(db, "nobody.signed.in");
    undo = () => pages.values.resetPolicy(db, { path: PATH, actor_id: "sam.admin" });
    expect(pages.values.changePolicy(db, { path: PATH, value: before + 7, actor_id: "sam.admin" }).ok).toBe(true);
    // The Policy page and the spend check show and use the same number, whichever copy reads.
    const shown = (c: Copy) => c.page.policyPage(db).find((r) => r.path === PATH)?.raw;
    expect([shown(pages), shown(api)]).toEqual([before + 7, before + 7]);
    expect(api.spend.allowanceFor(db, "nobody.signed.in")).toBe(before + 7);
    // A copy loaded after the change reads it too, and keeps the code's own proposal for "Proposed: …".
    const later = await copy();
    expect(later.spend.allowanceFor(db, "nobody.signed.in")).toBe(before + 7);
    expect(later.values.proposedValue(PATH)).toBe(before);
  });

  it("a team zone saved in Settings is the zone every copy keeps time in", async () => {
    const db = openDb(":memory:");
    const pages = await copy();
    const ticks = await copy();
    const was = ticks.zone.teamZone();
    undo = () => ticks.zone.setTeamZone(was);
    expect(pages.teamZone.saveTeamZone(db, "America/New_York", "sam.admin").ok).toBe(true);
    expect(ticks.zone.teamZone()).toBe("America/New_York");
  });

  it("a page that read the team zone before a save does not put the old zone back when it renders on the server", async () => {
    const db = openDb(":memory:");
    const pages = await copy();
    const was = pages.zone.teamZone();
    undo = () => pages.zone.setTeamZone(was);
    const read = pages.zone.teamZone();
    expect(pages.teamZone.saveTeamZone(db, read === "America/New_York" ? "America/Chicago" : "America/New_York", "sam.admin").ok).toBe(true);
    const saved = pages.zone.teamZone();
    const { renderToString } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { ZoneProvider } = await import("@/components/shell/zone");
    renderToString(createElement(ZoneProvider, { team: read, zone: read, children: "page" }));
    expect(pages.zone.teamZone()).toBe(saved);
  });

  it("Settings › CRM reads the last sync another copy made", async () => {
    const db = openDb(":memory:");
    const ticks = await copy();
    const pages = await copy();
    undo = () => pages.crm.resetCrmSyncState();
    const empty = { readRfps: async () => ({ rows: [], headers: [] }) } as unknown as Parameters<typeof ticks.crm.runCrmSync>[1];
    await ticks.crm.runCrmSync(db, empty, "sam.admin");
    expect(pages.crm.lastCrmSync()).toMatchObject({ ok: true, message: expect.stringMatching(/^Synced from the CRM/) });
  });
});
