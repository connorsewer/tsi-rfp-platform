import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { openActs } from "@/lib/today/acts";
import { TEAM_QUEUE } from "./actor";
import { recordBackgroundRun, stalledTasks } from "./background-health";

describe("background task health (D-162)", () => {
  it("asks the keeper only after a task keeps failing, in words, and clears on the next run that works", () => {
    const db = openDb(":memory:");
    const at = (m: number) => new Date(Date.UTC(2026, 9, 1, 14, m));
    recordBackgroundRun(db, "crm_sync", false, new Error("INVALID_TOKEN from https://www.zohoapis.com: status code 401"), at(0));
    recordBackgroundRun(db, "crm_sync", false, new Error("INVALID_TOKEN"), at(5));
    expect(stalledTasks(db)).toEqual([]);
    recordBackgroundRun(db, "crm_sync", false, new Error("request failed with status code 401"), at(10));
    const [t] = stalledTasks(db);
    expect(t).toMatchObject({ task: "crm_sync", failures: 3, failing_since: at(0).toISOString(), href: "/settings/crm" });
    expect(t.reason).not.toMatch(/401|zohoapis/);
    expect(openActs(db, TEAM_QUEUE).find((a) => a.kind === "background_stalled")).toMatchObject({ title: "Fix the CRM sync, which keeps failing", href: "/settings/crm" });

    recordBackgroundRun(db, "crm_sync", true, null, at(15));
    expect(stalledTasks(db)).toEqual([]);
    expect(openActs(db, TEAM_QUEUE).some((a) => a.kind === "background_stalled")).toBe(false);
  });

  it("counts one failed morning of the portal watch", () => {
    const db = openDb(":memory:");
    recordBackgroundRun(db, "portal_watch", false, "SEAO: the page changed");
    expect(stalledTasks(db)).toEqual([expect.objectContaining({ task: "portal_watch", reason: "SEAO: the page changed" })]);
  });
});
