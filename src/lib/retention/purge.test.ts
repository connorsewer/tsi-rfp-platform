import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { policy } from "@/config/policy";
import { openDb } from "@/lib/domain/db";
import { verifyChain } from "@/lib/domain/event-chain";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { eq } from "drizzle-orm";
import { intakeDetailPage } from "@/lib/intake/detail-page";
import { createIntakeEvent, intakeDetail, reviewIntake, stagedFile } from "@/lib/intake/intake";
import { maybeQueuePurge, noteFailedPurge, purge, purgeDue, purgeOn, retentionCategory, state, wouldRemove } from "./purge";
import { retentionNotice } from "./notice";

const NOW = new Date("2026-10-09T10:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function seed() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p1", name: "Pat One" }, { person_id: "sme", name: "Sam Expert" }]).run();
  db.insert(S.accounts).values({ person_id: "p1", actor_id: "pat.one", role: "writer" } as typeof S.accounts.$inferInsert).run();
  db.insert(S.sessions).values([
    { session_hash: "old", person_id: "p1", expires_at: ago(40), last_seen_at: ago(50) },
    { session_hash: "live", person_id: "p1", expires_at: ago(-10), last_seen_at: ago(0) },
  ]).run();
  const link = (token: string, expires: number, answered: boolean) => ({
    token_hash: token, target_type: "response_item" as const, target_id: "t", reviewer_person_id: "sme", requested_by: "pat.one", expires_at: ago(expires),
    ...(answered ? { completed_at: ago(expires + 1), action: "approve" as const, status: "completed" as const } : {}),
  });
  db.insert(S.review_requests).values([link("unused", 40, false), link("answered", 40, true), link("recent", 5, false)] as (typeof S.review_requests.$inferInsert)[]).run();
  db.insert(S.jobs).values([
    { kind: "draft", correlation_id: "a", status: "succeeded", finished_at: ago(100) },
    { kind: "draft", correlation_id: "b", status: "succeeded", finished_at: ago(10) },
    { kind: "draft", correlation_id: "c", status: "running", created_at: ago(200) },
  ]).run();
  const run = (days: number) => ({ correlation_id: "c", task_id: "t", task_version: "1", schema_version: "1", kind: "generate" as const, provider: "openai" as const, model_id: "m", prompt_hash: "h", status: "ok" as const, output: { text: "words" }, generated_at: ago(days) });
  const closed = db.insert(S.rfp_opportunities).values({ rfp_name: "Old", issuer_name: "I", lifecycle_state: "lost_closed", updated_at: ago(400) }).returning().get();
  const open = db.insert(S.rfp_opportunities).values({ rfp_name: "Open", issuer_name: "I", updated_at: ago(400) }).returning().get();
  // An old run on an open RFP stays: its tier recommendation and open questions are still read.
  db.insert(S.ai_runs).values([run(400), run(30), { ...run(400), rfp_id: open.rfp_id, output: { text: "open" } }]).run();
  for (const r of [closed, open]) {
    const item = db.insert(S.package_items).values({ rfp_id: r.rfp_id, source_type: "email_attachment", original_filename: "a.pdf", normalized_display_name: "a.pdf", captured_by: "x", storage_reference: "a" }).returning().get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id: r.rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: "t", char_count: 1 }).run();
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-retention-"));
  fs.mkdirSync(path.join(dataDir, "exports", "r1"), { recursive: true });
  const oldFile = path.join(dataDir, "exports", "r1", "old.docx");
  fs.writeFileSync(oldFile, "x");
  fs.utimesSync(oldFile, new Date(ago(200)), new Date(ago(200)));
  fs.writeFileSync(path.join(dataDir, "exports", "r1", "new.docx"), "x");
  return { db, dataDir };
}

const values = Object.values(policy.retention);
afterEach(() => {
  for (const v of values) (v as { status: string }).status = "pending_approval";
  vi.unstubAllEnvs();
});

describe("the retention purge", () => {
  it("counts what a value would delete before anyone approves it, and deletes nothing (D-255)", () => {
    const { db, dataDir } = seed();
    expect(retentionCategory("retention.review_links_days")).toBe("review_links");
    expect(retentionCategory("decision.decision_sla_hours")).toBeNull();
    expect(wouldRemove(db, "review_links", 30, { now: NOW, dataDir })).toBe(1);
    // A shorter keep reaches the link that expired 5 days ago too.
    expect(wouldRemove(db, "review_links", 3, { now: NOW, dataDir })).toBe(2);
    expect(wouldRemove(db, "export_files", 180, { now: NOW, dataDir })).toBe(1);
    expect(db.select().from(S.review_requests).all()).toHaveLength(3);
    expect(fs.readdirSync(path.join(dataDir, "exports", "r1"))).toHaveLength(2);
  });

  it("is off on a server that says RETENTION=off", () => {
    expect(purgeOn()).toBe(true);
    vi.stubEnv("RETENTION", "off");
    expect(purgeOn()).toBe(false);
  });

  it("only counts while every value is pending approval", () => {
    const { db, dataDir } = seed();
    const r = purge(db, { now: NOW, dataDir });
    expect(r.removed).toEqual({});
    expect(r.waiting).toEqual({ sessions: 1, review_links: 1, jobs: 1, ai_output: 1, export_files: 1, closed_rfp_text: 1 });
    expect(db.select().from(S.sessions).all()).toHaveLength(2);
    expect(db.select().from(S.workflow_events).all()).toEqual([]);
    expect(state(db).first_at).toBe(NOW.toISOString());
  });

  it("removes what an approved value says is past keeping, and nothing else", () => {
    const { db, dataDir } = seed();
    for (const v of values) (v as { status: string }).status = "approved";
    const r = purge(db, { now: NOW, dataDir });
    expect(r.removed).toEqual({ sessions: 1, review_links: 1, jobs: 1, ai_output: 1, export_files: 1, closed_rfp_text: 1 });
    expect(db.select().from(S.sessions).all().map((s) => s.session_hash)).toEqual(["live"]);
    expect(db.select().from(S.review_requests).all().map((x) => x.token_hash).sort()).toEqual(["answered", "recent"]);
    expect(db.select().from(S.jobs).all().map((j) => j.correlation_id).sort()).toEqual(["b", "c"]);
    const runs = db.select().from(S.ai_runs).all();
    expect(runs.map((x) => x.output)).toEqual([null, { text: "words" }, { text: "open" }]);
    expect(runs[0].prompt_hash).toBe("h");
    expect(db.select().from(S.document_chunks).all()).toHaveLength(1);
    expect(fs.readdirSync(path.join(dataDir, "exports", "r1"))).toEqual(["new.docx"]);
    const [ev] = db.select().from(S.workflow_events).all();
    expect(ev).toMatchObject({ event_type: "retention.purged", actor_type: "system", reason: expect.stringMatching(/^Removed 1 ended sessions, /) });
    // A second night finds nothing more.
    expect(purge(db, { now: new Date(NOW.getTime() + 86_400_000), dataDir }).removed).toEqual({});
  });

  it("leaves the event record whole: it only adds its own event, and the chain still holds", () => {
    const { db, dataDir } = seed();
    recordEvent(db, { correlation_id: "x", event_type: "rfp.created", actor_type: "user", actor_id: "pat.one" });
    for (const v of values) (v as { status: string }).status = "approved";
    purge(db, { now: NOW, dataDir });
    expect(db.select().from(S.workflow_events).all().map((e) => e.event_type)).toEqual(["rfp.created", "retention.purged"]);
    expect(verifyChain(db)).toMatchObject({ ok: true, checked: 2 });
  });

  it("runs once a night, after 4 a.m. on the team's clock", () => {
    // 4 a.m. Central on 9 October is 09:00Z.
    expect(purgeDue(null, new Date("2026-10-09T08:59:00Z"), "America/Chicago")).toBe(false);
    expect(purgeDue(null, new Date("2026-10-09T09:01:00Z"), "America/Chicago")).toBe(true);
    expect(purgeDue("2026-10-09T09:05:00Z", new Date("2026-10-09T20:00:00Z"), "America/Chicago")).toBe(false);
  });

  it("waits for the next night after a run that failed", () => {
    const { db } = seed();
    const after4 = new Date("2026-10-09T09:30:00Z");
    noteFailedPurge(db, new Date("2026-10-09T09:05:00Z"));
    expect(maybeQueuePurge(db, after4)).toBe(false);
    expect(maybeQueuePurge(db, new Date("2026-10-10T09:30:00Z"))).toBe(true);
    expect(maybeQueuePurge(db, new Date("2026-10-10T10:00:00Z"))).toBe(false);
  });

  it("tells the keeper on Today for three days after the first run", () => {
    const { db, dataDir } = seed();
    expect(retentionNotice(db, NOW)).toBeNull();
    purge(db, { now: NOW, dataDir });
    expect(retentionNotice(db, NOW)).toMatchObject({ title: "Old records are counted, not yet cleared", summary: expect.stringMatching(/would go once Retention on Policy is approved/) });
    const act = openActs(db, { ids: ["nikki.parker"], keeper: true }, NOW).find((a) => a.id === "background_stalled:retention");
    expect(act).toMatchObject({ href: "/policy", priority: "informational" });
    expect(openActs(db, { ids: ["pat.one"], keeper: false }, NOW).some((a) => a.id === "background_stalled:retention")).toBe(false);
    expect(retentionNotice(db, new Date(NOW.getTime() + 4 * 86_400_000))).toBeNull();
  });
  it("clears an Intake notice's staged files only when no RFP links it and the days have passed", () => {
    const { db, dataDir } = seed();
    vi.stubEnv("INTAKE_STAGE_DIR", path.join(dataDir, "intake"));
    const notice = (state: string, extra: Partial<typeof S.intake_events.$inferInsert> = {}) => {
      const n = createIntakeEvent(db, { source_channel: "manual_upload", subject: state, files: [{ original_filename: "RFP.pdf", buffer: Buffer.from("pdf") }] });
      db.update(S.intake_events).set({ state, updated_at: ago(200), ...extra } as Partial<typeof S.intake_events.$inferInsert>).where(eq(S.intake_events.intake_event_id, n.intake_event_id)).run();
      const [file] = intakeDetail(db, n.intake_event_id).files;
      return { id: n.intake_event_id, dir: path.dirname(file.path), checksum: file.checksum };
    };
    const closed = notice("closed_pre_zoho");
    const recent = notice("closed_pre_zoho", { updated_at: ago(10) });
    const open = notice("received");
    const unlinked = notice("package_acquisition", { review_outcome: "converted_to_rfp_opportunity" });
    const addendum = notice("added_to_rfp", { review_outcome: "added_to_rfp" });
    const linked = notice("package_acquisition", { review_outcome: "converted_to_rfp_opportunity" });
    db.insert(S.rfp_opportunities).values({ rfp_name: "Kept", issuer_name: "I", intake_event_id: linked.id }).run();

    expect(purge(db, { now: NOW, dataDir }).waiting).toMatchObject({ intake_files: 3 });
    expect(fs.existsSync(closed.dir)).toBe(true);
    (policy.retention.intake_files_days as { status: string }).status = "approved";
    expect(purge(db, { now: NOW, dataDir }).removed).toEqual({ intake_files: 3 });
    expect([closed, unlinked, addendum].map((n) => fs.existsSync(n.dir))).toEqual([false, false, false]);
    expect([recent, open, linked].map((n) => fs.existsSync(n.dir))).toEqual([true, true, true]);
    expect(db.select().from(S.intake_events).all()).toHaveLength(6);

    // Reviewed again after the purge: the notice still opens, its file reads as cleared, nothing throws.
    expect(intakeDetailPage(db, closed.id)?.filesCleared).toBe(true);
    expect(intakeDetailPage(db, recent.id)?.filesCleared).toBe(false);
    expect(stagedFile(db, closed.id, closed.checksum)).toBeNull();
    expect(stagedFile(db, recent.id, recent.checksum)).not.toBeNull();
    expect(() => reviewIntake(db, { intake_event_id: closed.id, review_outcome: "pending", reviewed_by: "pat.one" })).not.toThrow();
  });
});
