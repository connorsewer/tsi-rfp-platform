import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { savedByName, savedMeanwhile } from "./latest-version";
import * as S from "./schema";

// D-430: who saved first is said by name, never by account or key id.
function db() {
  const d = openDb(":memory:");
  d.insert(S.people).values({ person_id: "p-nikki", name: "Nikki Parker" }).run();
  d.insert(S.accounts).values({ person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin" }).run();
  d.insert(S.people).values({ person_id: "p-dani", name: "Danielle (Dani) Smathers" }).run();
  d.insert(S.accounts).values({ person_id: "p-dani", actor_id: "dsmathers", role: "writer" }).run();
  d.insert(S.agent_keys).values({ name: "proposal-helper", key_hash: "h", key_hint: "sk_1", on_behalf_of: "nikki.parker", lanes: [], daily_cap_usd: 1, expires_at: "2027-01-01T00:00:00.000Z", created_by: "nikki.parker" }).run();
  return d;
}
const row = (edited_by: string | null) => ({ edited_by, ai_run_id: null });

describe("savedByName", () => {
  it("reads a person by their People name, whatever their account id looks like", () => {
    const d = db();
    expect(savedByName(d, row("nikki.parker"))).toBe("Nikki Parker");
    expect(savedByName(d, row("dsmathers"))).toBe("Danielle (Dani) Smathers");
  });

  it("reads an expert's edit, filed under their People id, by their name", () => {
    expect(savedByName(db(), row("p-dani"))).toBe("Danielle (Dani) Smathers");
  });

  it("reads a first.last id without an account as a name", () => {
    expect(savedByName(db(), row("sam.lee"))).toBe("Sam Lee");
  });

  it("reads the drafter and Signet's own work as Signet", () => {
    const d = db();
    expect(savedByName(d, row(null))).toBe("Signet");
    expect(savedByName(d, row("draft.draftResponse"))).toBe("Signet");
    expect(savedByName(d, row("system"))).toBe("Signet");
  });

  it("reads an agent key in plain words, with the person it acts for", () => {
    const d = db();
    expect(savedByName(d, row("agent.proposal-helper"))).toBe("Agent proposal-helper for Nikki Parker");
    expect(savedByName(d, row("agent.gone"))).toBe("Agent gone");
  });

  it("reads an erased person as Former colleague", () => {
    expect(savedByName(db(), row("former.3f2a"))).toBe("Former colleague");
  });
});

describe("savedMeanwhile", () => {
  it("names who, which version and when, and says what to do", () => {
    const d = db();
    const latest = { ...row("nikki.parker"), version: 3, response_item_id: "v3", edited_at: "2026-11-07T09:14:00.000Z", created_at: "2026-11-07T09:14:00.000Z" } as Parameters<typeof savedMeanwhile>[1];
    const said = savedMeanwhile(d, latest, 2);
    expect(said.message).toMatch(/^Nikki Parker saved version 3 on Nov 7, .+, after version 2 was opened\. Read version 3 first, then try again\.$/);
    expect(said.message).not.toContain("nikki.parker");
    expect(said.saved_first).toEqual({ version: 3, response_item_id: "v3", by: "Nikki Parker", drafted: false, at: "2026-11-07T09:14:00.000Z" });
  });
});
