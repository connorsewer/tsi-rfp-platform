import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { drain } from "@/lib/chain/queue";
import { openDb } from "@/lib/domain/db";
import { jobs, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { writeNoteVersion } from "./matrix-notes";

const drafted: string[] = [];
const CHARGE = { spend_owner: "nikki.parker", via: "button" as const };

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

const { NOTES_KIND, notesToDraft, startNotesDraft } = await import("./matrix-draft");
// Loaded once here, as on the live site, so a run picked up without its own gateway starts at once.
await import("@/lib/ai-gateway/index");

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "NJNG AR Collection", issuer_name: "NJNG", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, text: string) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, category: "general", kind: "instruction", requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory" }).returning().get();
  row(0, "Account research, customer location services, and skip tracing.");
  row(1, "Placement acknowledgment and account availability.");
  return { db, rfp_id: rfp.rfp_id };
}

describe("drafting matrix notes in the background (D-298)", () => {
  it("drafts each row once when a run left waiting by a restart and a newer press are both in line", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    const rows = notesToDraft(db, rfp_id);
    expect(rows).toHaveLength(2);
    // The run a restart left waiting: queued before this process, never started.
    const old = db
      .insert(jobs)
      .values({ kind: NOTES_KIND, rfp_id, correlation_id: "matrix-notes-old", status: "queued", progress: 0, progress_message: "2 rows to draft", payload: { only: rows }, created_at: new Date(Date.now() - 60 * 60_000).toISOString() })
      .returning()
      .get();
    const gateway = {} as AiGateway;
    const pressed = startNotesDraft(db, gateway, rfp_id, CHARGE);
    expect(pressed.ok).toBe(true);
    await drain(db);
    expect(drafted.sort()).toEqual([...rows].sort());
    expect(notesToDraft(db, rfp_id)).toEqual([]);
    expect(db.select().from(jobs).where(eq(jobs.job_id, old.job_id)).get()).toMatchObject({ status: "cancelled", progress_message: "A newer run took its place." });
    expect(db.select().from(jobs).where(eq(jobs.job_id, pressed.job_id!)).get()?.status).toBe("succeeded");
  });

  it("still drafts when it is the only run", async () => {
    drafted.length = 0;
    const { db, rfp_id } = setup();
    startNotesDraft(db, {} as AiGateway, rfp_id, CHARGE);
    await drain(db);
    expect(drafted).toHaveLength(2);
  });
});
