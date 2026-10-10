import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import type { CrmAdapter, CrmNoteModule } from "@/lib/crm/adapter";
import { setCrmWriteOff } from "@/lib/crm/write-switch";
import { CRM_WRITE_EVENT } from "@/lib/crm/write-back";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { package_items, rfp_opportunities, triage_decision_packages, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { GO_NO_GO_ACTIONS } from "./actions";
import { addGoNoGoNote, goNoGoNoteText, NOTE_ADDED, NOTE_MAX, previewGoNoGoNote } from "./crm-note";
import { makeGoNoGo } from "./store";
import { summaryWords } from "./words";

const ENV = { APP_URL: "https://app.example" };

// The summary's version takes its time from the event row, which reads the clock: hold the clock on the day the tests name.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-09T12:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});
const RECORD = "7171038000000900001";
const DEAL = "7171038000000800001";

// The note names the day it was made, so the clock is held where the expected words were written.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-09T12:00:00Z") }));
afterEach(() => vi.useRealTimers());

function setup(opts: { link?: "agree" | "disagree" | "none"; started?: boolean; deal?: boolean; state?: "decision_pending" | "no_pursue_closed" } = {}) {
  const db = openDb(":memory:");
  const link = opts.link ?? "agree";
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Patient billing", issuer_name: "Unity Health", line_of_business: "HCRCM", lifecycle_state: opts.state ?? "decision_pending", zoho_rfp_record_id: link === "none" ? null : RECORD, zoho_deal_id: opts.deal ? DEAL : null })
    .returning()
    .get();
  if (link !== "none") db.insert(zoho_rfp_records).values({ zoho_record_id: link === "agree" ? RECORD : "7171038000000900999", rfp_id: rfp.rfp_id }).run();
  const item = db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation", captured_by: "test", storage_reference: "x" }).returning().get();
  db.insert(triage_decision_packages)
    .values({
      rfp_id: rfp.rfp_id,
      version: 1,
      package_completeness_summary: "Complete.",
      executive_summary: "Uncited.",
      gate_summary: { classification: "pass_candidate", blockers: [], conditions: [] },
      attractiveness_summary: { level: "high", positive_factors: [{ text: "Core healthcare work.", citations: [{ source_object_type: "package_item", source_object_id: item.package_item_id, locator_value: "page 14" }] }], concerns: [] },
      delivery_feasibility_summary: { level: "moderate", factors: [], days_remaining: 10 },
      risk_summary: { level: "low", risks: [] },
      missing_information: [],
      recommended_decision: "pursue",
      recommended_support_tier: "standard",
      recommendation_confidence: 0.85,
      material_assumptions: [],
      required_decision_owner_id: "nikki.parker",
      decision_due_at: "2026-10-10T12:00:00.000Z",
      generated_at: "2026-10-08T12:00:00.000Z",
    })
    .run();
  if (opts.started ?? true) recordEvent(db, { correlation_id: "w", event_type: CRM_WRITE_EVENT, actor_type: "user", actor_id: "connor.laughlin", metadata: { zoho_record_id: RECORD, fields: {} } });
  const made = makeGoNoGo(db, { rfp_id: rfp.rfp_id, actor_id: "neil.brooks", now: new Date("2026-10-09T12:00:00.000Z") });
  if (!made.ok) throw new Error("not made");
  return { db, rfp_id: rfp.rfp_id, version: made.version };
}

/** The CRM as a list of records: a note on a record it doesn't have is refused. */
function memoryCrm(known: string[] = [RECORD, DEAL]) {
  const added: Array<{ module: CrmNoteModule; id: string; title: string; body: string }> = [];
  let next = 1;
  const adapter = {
    name: "zoho",
    configured: () => true,
    check: async () => ({ org: "Fictional Co", user: null }),
    readRfps: async () => ({ rows: [], headers: [] }),
    updateRfps: async () => [],
    addNote: async (module: CrmNoteModule, id: string, note: { title: string; body: string }) => {
      if (!known.includes(id)) return { ok: false as const, message: "INVALID_DATA on id" };
      added.push({ module, id, ...note });
      return { ok: true as const, id: `note-${next++}` };
    },
  } satisfies CrmAdapter;
  return { adapter, added };
}

const writer: Principal = { person_id: "neil.brooks", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "c1" };

describe("the go/no-go note's stops (D-179)", () => {
  it("previews the exact text for the linked record, with the app's own address and no review link", () => {
    const { db, rfp_id } = setup({ deal: true });
    const p = previewGoNoGoNote(db, { rfp_id, env: ENV });
    if (!p.ok) throw new Error(p.message);
    expect(p.preview.targets).toEqual({ record_id: RECORD, deal_id: DEAL });
    expect(p.preview.title).toBe("Go/no-go summary, Oct 9, 2026");
    expect(p.preview.body).toContain("The system suggests pursue.");
    expect(p.preview.body).toContain(`See the summary in the app: https://app.example/rfps/${rfp_id}/decision/summary`);
    expect(p.preview.body).not.toMatch(/\/r\//);
  });

  it("holds while write-back is switched off, before a person's first write, on a D-161 disagreement, with no link, and on a closed RFP", () => {
    const off = setup();
    setCrmWriteOff(off.db, { off: true, actor_id: "connor.laughlin" });
    expect(previewGoNoGoNote(off.db, { rfp_id: off.rfp_id, env: ENV })).toMatchObject({ ok: false, message: expect.stringMatching(/off in Settings/) });
    const env = setup();
    expect(previewGoNoGoNote(env.db, { rfp_id: env.rfp_id, env: { ...ENV, CRM_WRITE: "off" } })).toMatchObject({ ok: false, message: expect.stringMatching(/CRM_WRITE=off/) });
    const fresh = setup({ started: false });
    expect(previewGoNoGoNote(fresh.db, { rfp_id: fresh.rfp_id, env: ENV })).toMatchObject({ ok: false, message: "Nothing goes to the CRM until a super admin makes the first write from Settings › CRM." });
    const split = setup({ link: "disagree" });
    expect(previewGoNoGoNote(split.db, { rfp_id: split.rfp_id, env: ENV })).toMatchObject({ ok: false, message: expect.stringMatching(/relinks/) });
    const none = setup({ link: "none" });
    expect(previewGoNoGoNote(none.db, { rfp_id: none.rfp_id, env: ENV })).toMatchObject({ ok: false, message: expect.stringMatching(/isn't tied/) });
    const closed = setup({ state: "no_pursue_closed" });
    expect(previewGoNoGoNote(closed.db, { rfp_id: closed.rfp_id, env: ENV })).toMatchObject({ ok: false, message: expect.stringMatching(/closed/) });
  });
});

describe("adding the note", () => {
  it("adds one note to the record, and the deal only when ticked, recording the hash and note ids but never the text", async () => {
    const { db, rfp_id, version } = setup({ deal: true });
    const crm = memoryCrm();
    const one = await addGoNoGoNote(db, crm.adapter, { rfp_id, actor_id: "neil.brooks", deal: false, env: ENV });
    expect(one).toMatchObject({ ok: true, message: "Note added to the RFP's CRM record.", notes: [{ module: "RFPS_Details", id: "note-1" }] });
    const both = await addGoNoGoNote(db, crm.adapter, { rfp_id, actor_id: "neil.brooks", deal: true, env: ENV });
    expect(both).toMatchObject({ ok: true, message: "Note added to the RFP's CRM record and its deal." });
    expect(crm.added.map((a) => [a.module, a.id])).toEqual([
      ["RFPS_Details", RECORD],
      ["RFPS_Details", RECORD],
      ["Deals", DEAL],
    ]);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, NOTE_ADDED)).all();
    expect(events).toHaveLength(2);
    expect(events[0]!.metadata).toMatchObject({ sequence: version.sequence, hash: version.hash });
    expect(JSON.stringify(events)).not.toContain("The system suggests");
    expect(previewGoNoGoNote(db, { rfp_id, env: ENV })).toMatchObject({ ok: true, preview: { before: "The CRM has the Oct 9, 2026 summary; this adds the Oct 9, 2026 one." } });
  });

  it("records nothing when the CRM refuses, and says so", async () => {
    const { db, rfp_id } = setup();
    const r = await addGoNoGoNote(db, memoryCrm([]).adapter, { rfp_id, actor_id: "neil.brooks", deal: false, env: ENV });
    expect(r).toMatchObject({ ok: false, message: "The CRM didn't take the note: the RFP record (INVALID_DATA on id)." });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, NOTE_ADDED)).all()).toEqual([]);
  });

  it("keeps a long note short and still points at the app", () => {
    const { rfp_id, version } = setup();
    const w = summaryWords(version.summary, { at: version.made_at, by: "neil.brooks" }, () => "Neil Brooks", "America/Chicago");
    const long = { ...w, parts: w.parts.map((p) => (p.id === "open" ? { ...p, items: Array.from({ length: 200 }, (_, i) => `Open question ${i} with enough words to fill the line`) } : p)) };
    const note = goNoGoNoteText(long, { url: `https://app.example/rfps/${rfp_id}/decision/summary`, made_on: "Oct 9, 2026" });
    expect(note.body.length).toBeLessThanOrEqual(NOTE_MAX);
    expect(note.body).toContain("The rest is cut here to keep the note short.");
    expect(note.body.endsWith(`See the summary in the app: https://app.example/rfps/${rfp_id}/decision/summary`)).toBe(true);
  });

  it("is a writer's confirm act that refuses a closed RFP", async () => {
    const { db, rfp_id } = setup({ state: "no_pursue_closed" });
    const def = GO_NO_GO_ACTIONS.go_no_go_note;
    expect(def.class).toBe("confirm");
    expect(def.closedOk).toBeUndefined();
    expect(await runAction(def, writer, { rfp_id, deal: false }, { db })).toMatchObject({ ok: false, code: "rfp_closed" });
  });
});
