import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { practice_rfps } from "@/lib/domain/schema";
import { checklistProgress, gettingStarted } from "./checklist";
import { FRESH } from "./onboarding";
import { recordEvents } from "@/lib/domain/events";

const event = (actor_id: string, event_type: string) => ({ correlation_id: "t", event_type: event_type as never, actor_type: "user" as const, actor_id });

describe("getting started", () => {
  it("ticks each act from what the person did, not what anyone else did", () => {
    const db = openDb(":memory:");
    const dani = { actorId: "dani.smathers", role: "writer" as const };
    recordEvents(db, [event("nikki.parker", "response_item.approved"), event("dani.smathers", "sme_question.dispatch_approved")]);
    db.insert(practice_rfps).values({ rfp_id: "p1", actor_id: "dani.smathers" }).run();
    const items = gettingStarted(db, dani, { ...FRESH, chaptersDone: ["flow"] }, { signIn: true, practiceHref: "/rfps/p1/decision?tour=practice.0.p1" })!;
    expect(Object.fromEntries(items.map((i) => [i.key, i.done]))).toEqual({ tour: true, practice: true, act: true, approve: false, ask: true });
    expect(items.find((i) => i.key === "approve")?.href).toBe("/rfps/p1/decision?tour=practice.0.p1");
    expect(checklistProgress(items)).toEqual({ done: 4, of: 5 });
  });

  it("asks a super admin to invite someone only once people sign in, and a viewer nothing", () => {
    const db = openDb(":memory:");
    expect(gettingStarted(db, { actorId: "a", role: "super_admin" }, FRESH, { signIn: false, practiceHref: null })!.map((i) => i.key)).not.toContain("invite");
    expect(gettingStarted(db, { actorId: "a", role: "super_admin" }, FRESH, { signIn: true, practiceHref: null })!.map((i) => i.key)).toContain("invite");
    expect(gettingStarted(db, { actorId: "a", role: "viewer" }, FRESH, { signIn: true, practiceHref: null })).toBeNull();
  });
});
