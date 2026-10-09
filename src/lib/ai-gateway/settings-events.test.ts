import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { saveTeamZone } from "@/lib/time/team-zone";
import { recordTierChange, type Tiers } from "./settings";

// G-05. Settings an auditor asks about: who changed the model, who moved the team's clock.
const tiers: Tiers = { fast: { provider: "openai", model_id: "gpt-6-luna" }, reasoning: { provider: "openai", model_id: "gpt-6-sol" } };
const events = (db: ReturnType<typeof openDb>, type: "settings.models_changed" | "settings.team_zone_changed") =>
  db.select().from(workflow_events).where(eq(workflow_events.event_type, type)).all();

describe("settings changes on the record (G-05)", () => {
  it("records which tiers moved, from what to what, and who moved them", () => {
    const db = openDb(":memory:");
    const next: Tiers = { ...tiers, reasoning: { provider: "anthropic", model_id: "claude-opus-5-5" } };
    recordTierChange(db, tiers, next, "connor.laughlin");
    const [e] = events(db, "settings.models_changed");
    expect(e).toMatchObject({ actor_type: "user", actor_id: "connor.laughlin", related_object_id: "ai_gateway.tiers" });
    expect(e.metadata).toEqual({ changes: { reasoning: { from: tiers.reasoning, to: next.reasoning } } });
  });

  it("writes nothing when nothing moved", () => {
    const db = openDb(":memory:");
    recordTierChange(db, tiers, { ...tiers }, "connor.laughlin");
    expect(events(db, "settings.models_changed")).toEqual([]);
  });

  it("records a change of the team's zone with both sides, and not a save of the same zone", () => {
    const db = openDb(":memory:");
    expect(saveTeamZone(db, "America/Denver", "nikki.parker").ok).toBe(true);
    expect(saveTeamZone(db, "America/Denver", "nikki.parker").ok).toBe(true);
    const all = events(db, "settings.team_zone_changed");
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ actor_id: "nikki.parker", previous_state: "America/Chicago", new_state: "America/Denver" });
    saveTeamZone(db, "America/Chicago", "nikki.parker");
  });
});
