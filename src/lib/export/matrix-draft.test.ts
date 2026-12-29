import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { drain, startWorker } from "@/lib/chain/queue";
import { openDb } from "@/lib/domain/db";
import { jobs, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { writeNoteVersion } from "./matrix-notes";

const drafted: string[] = [];
const CHARGE = { spend_owner: "sam.writer", via: "button" as const };

// The run's only paid step: here it writes the drafted note a real draft would, after a pause, so two runs interleave.
vi.mock("@/lib/draft/draft", async (original) => ({
  ...(await original<typeof import("@/lib/draft/draft")>()),
  draftResponse: vi.fn(async (db: ReturnType<typeof openDb>, _gateway: AiGateway, input: { rfp_id: string; requirement_id: string }) => {
    await new Promise((r) => setTimeout(r, 5));
    drafted.push(input.requirement_id);
    writeNoteVersion(db, { rfp_id: input.rfp_id, requirement_id: input.requirement_id, note_text: "Drafted from the library.", by: null, correlation_id: "c" });
    return { status: "ok" };
  }),
}));

const { NOTES_KIND, notesDraftRefusal, notesToDraft, startNotesDraft } = await import("./matrix-draft");
// Loaded once here, as on the live site, so a run picked up without its own gateway starts at once.
await import("@/lib/ai-gateway/index");

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Gas Utility Collections", issuer_name: "Example Gas", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, text: string) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, category: "general", kind: "instruction", requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory" }).returning().get();
  row(0, "Account research, customer location services, and skip tracing.");
  row(1, "Placement acknowledgment and account availability.");
  return { db, rfp_id: rfp.rfp_id };
}

describe("drafting matrix notes in the background (D-298)", () => {
  const queued = (db: ReturnType<typeof openDb>, rfp_id: string, only: string[], created_at: Date) =>
    db
      .insert(jobs)
      .values({ kind: NOTES_KIND, rfp_id, correlation_id: `matrix-notes-${created_at.getTime()}`, status: "queued", progress: 0, progress_message: `${only.length} rows to draft`, payload: { only, ...CHARGE }, created_at: created_at.toISOString() })
      .returning()
      .get();

  it("never starts a run that was waiting when the site restarted", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    const old = queued(db, rfp_id, notesToDraft(db, rfp_id), new Date(Date.now() - process.uptime() * 1000 - 60_000));
    startWorker(db, {} as AiGateway, { recover: true });
    await drain(db);
    expect(drafted).toEqual([]);
    expect(db.select().from(jobs).where(eq(jobs.job_id, old.job_id)).get()).toMatchObject({ status: "failed", progress_message: "The site restarted while this ran. Run it again." });
    expect(notesToDraft(db, rfp_id)).toHaveLength(2);
    // Draft notes stays a normal act: a person presses it again.
    expect(notesDraftRefusal(db, rfp_id)).toBeNull();
  });

  it("drafts a run put back in line after a passing failure, even across a restart", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    const rows = notesToDraft(db, rfp_id);
    const before = new Date(Date.now() - process.uptime() * 1000 - 60_000);
    const retry = queued(db, rfp_id, rows, before);
    // It ran once and the AI service did not answer, so it waited its backoff when the site restarted.
    db.update(jobs).set({ attempts: 1, started_at: before.toISOString() }).where(eq(jobs.job_id, retry.job_id)).run();
    startWorker(db, {} as AiGateway, { recover: true });
    await drain(db);
    expect(db.select().from(jobs).where(eq(jobs.job_id, retry.job_id)).get()).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(drafted.sort()).toEqual([...rows].sort());
  });

  it("drafts each row once when a stuck older run and a newer press are both in line", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    const rows = notesToDraft(db, rfp_id);
    const old = queued(db, rfp_id, rows, new Date());
    // Nothing has vouched for it in 20 minutes, so the page shows it stopped and lets a person press again.
    db.update(jobs).set({ heartbeat_at: new Date(Date.now() - 20 * 60_000).toISOString() }).where(eq(jobs.job_id, old.job_id)).run();
    await new Promise((r) => setTimeout(r, 2));
    const pressed = startNotesDraft(db, {} as AiGateway, rfp_id, CHARGE);
    expect(pressed.ok).toBe(true);
    await drain(db);
    expect(drafted.sort()).toEqual([...rows].sort());
    expect(notesToDraft(db, rfp_id)).toEqual([]);
    expect(db.select().from(jobs).where(eq(jobs.job_id, old.job_id)).get()).toMatchObject({ status: "cancelled", progress_message: "A newer run took its place." });
    expect(db.select().from(jobs).where(eq(jobs.job_id, pressed.job_id!)).get()?.status).toBe("succeeded");
  });

  it("an older run still drafts when the newer one was stopped", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    const rows = notesToDraft(db, rfp_id);
    queued(db, rfp_id, rows, new Date());
    await new Promise((r) => setTimeout(r, 2));
    db.update(jobs).set({ status: "cancelled" }).where(eq(jobs.job_id, queued(db, rfp_id, rows, new Date()).job_id)).run();
    startWorker(db, {} as AiGateway, { recover: false });
    await drain(db);
    expect(drafted.sort()).toEqual([...rows].sort());
  });

  it("still drafts when it is the only run", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    startNotesDraft(db, {} as AiGateway, rfp_id, CHARGE);
    await drain(db);
    expect(drafted).toHaveLength(2);
  });
});
