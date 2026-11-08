import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { policy } from "@/config/policy";
import { DEFAULT_TEAM_ZONE, setTeamZone, teamZone } from "@/lib/time/zone";
import { openAppDb, openDb } from "./db";
import { policy_values, settings } from "./schema";

const dirs: string[] = [];
const PROPOSED = policy.spend.super_admin_usd.value;

afterEach(() => {
  // The policy object and the zone are shared by every test in this file's worker: put the code's proposals back.
  policy.spend.super_admin_usd.value = PROPOSED;
  setTeamZone(DEFAULT_TEAM_ZONE);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A database file where a super admin approved a different allowance and set the team's zone. */
function decided(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-db-"));
  dirs.push(dir);
  const file = path.join(dir, "rfp.sqlite");
  const db = openDb(file);
  db.insert(policy_values).values({ path: "spend.super_admin_usd", value_json: PROPOSED + 7, approved_by: "sam.admin", approved_at: new Date().toISOString(), note: null }).run();
  db.insert(settings).values({ key: "team_time_zone", value: { zone: "America/New_York", changed_by: "sam.admin", changed_at: new Date().toISOString() }, updated_at: new Date().toISOString() }).run();
  db.$client.close();
  return file;
}

describe("opening the database the way the app does", () => {
  it("lays the approved policy values and the team's zone, which openDb alone does not", () => {
    const file = decided();
    openDb(file).$client.close();
    expect([policy.spend.super_admin_usd.value, teamZone()]).toEqual([PROPOSED, DEFAULT_TEAM_ZONE]);
    openAppDb(file).$client.close();
    expect([policy.spend.super_admin_usd.value, teamZone()]).toEqual([PROPOSED + 7, "America/New_York"]);
  });
});
