import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { draftsLeft, recoverJobs } from "./recover";

const offline = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

function seed(state = "drafting") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: state as never }).returning().get();
  for (const i of [0, 1, 2]) {
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).run();
  }
  return { db, rfp };
}

const before = new Date(Date.now() - 60_000).toISOString();

describe("recovering runs after a restart (AI plan phase 2)", () => {
  it("counts what a drafting run had left", () => {
    expect(draftsLeft({ payload: { queued: 10 }, progress: 0.3 } as never)).toBe(7);
    expect(draftsLeft({ payload: {}, progress: 0 } as never)).toBe(0);
  });

  it("closes an interrupted drafting run and picks it back up for what was left", () => {
    const { db, rfp } = seed();
    const old = db.insert(S.jobs).values({ kind: "drafting", rfp_id: rfp.rfp_id, correlation_id: "c", status: "running", progress: 1 / 3, payload: { queued: 3, autopilot: true }, created_at: before }).returning().get();
    const r = recoverJobs(db, offline);
    expect(r.closed).toBe(1);
    expect(r.resumed).toHaveLength(1);
    const closed = db.select().from(S.jobs).where(eq(S.jobs.job_id, old.job_id)).get()!;
    expect(closed.status).toBe("failed");
    expect(closed.error).toContain("It started again on its own.");
    const next = db.select().from(S.jobs).where(eq(S.jobs.job_id, r.resumed[0].job_id)).get()!;
    expect(next.payload).toMatchObject({ resumed_from: old.job_id, autopilot: true, queued: 2 });
  });

  it("closes a run it can't resume with a sentence saying to run it again", () => {
    const { db, rfp } = seed();
    db.insert(S.jobs).values({ kind: "library_import", rfp_id: rfp.rfp_id, correlation_id: "c", status: "running", progress: 0.5, payload: {}, created_at: before }).run();
    const r = recoverJobs(db, offline);
    expect(r).toEqual({ closed: 1, resumed: [] });
    expect(db.select().from(S.jobs).get()!.error).toBe("The site restarted while this ran. Run it again.");
  });

  it("leaves runs started after boot alone", () => {
    const { db, rfp } = seed();
    db.insert(S.jobs).values({ kind: "drafting", rfp_id: rfp.rfp_id, correlation_id: "c", status: "running", progress: 0, payload: { queued: 3 } }).run();
    expect(recoverJobs(db, offline, new Date(Date.now() - 60_000))).toEqual({ closed: 0, resumed: [] });
  });
});
