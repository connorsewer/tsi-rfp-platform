import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { readView } from "@/lib/ask/views";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { requirementsNeedingDraft } from "@/lib/draft/batch";
import { exportPage } from "@/lib/export/export-page";
import { doneCounts } from "@/lib/review/question-done";
import { answerRows, filterOf } from "@/lib/write/answers";
import { exhibitsOf, tiedRequirementIds, versionsOf } from "./read";
import { exhibitFileProblem, versionBytes } from "./store";
import { addExhibit, addVersion, putBackExhibit, restoreVersion, takeOffExhibit, tieExhibit, untieExhibit } from "./work";

// D-222: an RFP's exhibits, TSI's own files that go in with the response. Files land in a folder this
// test owns, never data/exhibits; a library document's file is read from another.
const temp = vi.hoisted(() => ({ exhibits: "", library: "" }));
vi.mock("./store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./store")>();
  return { ...real, storeVersion: (db: Db, input: Parameters<typeof real.storeVersion>[1], opts: Parameters<typeof real.storeVersion>[2] = {}) => real.storeVersion(db, input, { ...opts, dir: temp.exhibits }) };
});
vi.mock("./work", async (importOriginal) => {
  const real = await importOriginal<typeof import("./work")>();
  return { ...real, addFromLibrary: (db: Db, input: Parameters<typeof real.addFromLibrary>[1], opts: Parameters<typeof real.addFromLibrary>[2] = {}) => real.addFromLibrary(db, input, { ...opts, libraryDir: temp.library }) };
});

temp.exhibits = fs.mkdtempSync(path.join(os.tmpdir(), "exhibits-"));
temp.library = fs.mkdtempSync(path.join(os.tmpdir(), "exhibits-library-"));
afterAll(() => {
  fs.rmSync(temp.exhibits, { recursive: true, force: true });
  fs.rmSync(temp.library, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANA = { person_id: "p-joana", actor_id: "joana.neal", role: "writer" } as const;
const PDF = Buffer.from("%PDF-1.4\n%fake\n");

/** An RFP in drafting with three questions, the last a File upload, and a library document with its file. */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-joana", name: "Joana Neal" }]).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "FAU RFP", issuer_name: "FAU", lifecycle_state: "drafting", proposal_writer_ids: ["joana.neal"] }).returning().get();
  const rfp_id = rfp.rfp_id;
  const q = (ordinal: number, label: string, text: string, response_type: "narrative" | "file_upload" = "narrative") =>
    db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind: "question", source_label: label, response_type }).returning().get();
  const security = q(0, "3.1", "Describe your security program.");
  const reports = q(1, "3.2", "Describe your client reports.");
  const audit = q(2, "3.3", "Upload your latest audit.", "file_upload");
  const stored = `${"a".repeat(64)}.pdf`;
  fs.writeFileSync(path.join(temp.library, stored), PDF);
  const soc = db
    .insert(S.content_items)
    .values({ title: "SOC 2 report - TSI - 2026", content_type: "attachment", content_text_or_reference: "SOC 2", content_hash: "soc", trust_status: "approved_trusted", origin: "document_library", metadata: { entity: "TSI", file: { stored, name: "SOC 2 report.pdf" } } })
    .returning()
    .get();
  return { db, rfp_id, security, reports, audit, soc };
}

const add = (s: ReturnType<typeof setup>, name: string, requirement_id?: string) => {
  const r = addExhibit(s.db, { rfp_id: s.rfp_id, actor_id: "joana.neal", name, bytes: PDF, how: "upload", requirement_id });
  if (!r.ok) throw new Error(r.message);
  return r.exhibit_id!;
};

describe("an RFP's exhibits", () => {
  it("numbers the tied ones by where the response first refers to them, then the rest in the order they came", () => {
    const s = setup();
    const loose = add(s, "Org chart.pdf");
    const late = add(s, "Sample report.pdf", s.reports.requirement_id);
    const early = add(s, "Security policy.pdf", s.security.requirement_id);
    expect(exhibitsOf(s.db, s.rfp_id).map((e) => [e.name, e.number])).toEqual([
      ["Security policy.pdf", 1],
      ["Sample report.pdf", 2],
      ["Org chart.pdf", 3],
    ]);
    // Tied to the first question too, the sample report comes first; untied, the policy goes to the end.
    expect(tieExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: late, requirement_id: s.security.requirement_id, actor_id: "joana.neal" }).ok).toBe(true);
    expect(untieExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: early, requirement_id: s.security.requirement_id, actor_id: "joana.neal" }).ok).toBe(true);
    expect(exhibitsOf(s.db, s.rfp_id).map((e) => e.exhibit_id)).toEqual([late, loose, early]);
  });

  it("refuses a file type the page doesn't take, and one over 50 MB", () => {
    expect(exhibitFileProblem("tool.exe", 10)).toBeTruthy();
    expect(exhibitFileProblem("big.pdf", 51 * 1024 * 1024)).toBeTruthy();
    expect(exhibitFileProblem("Audit.PDF", 10)).toBeNull();
  });

  it("takes an exhibit off and puts it back, keeping its file and ties", () => {
    const s = setup();
    const id = add(s, "Audit.pdf", s.audit.requirement_id);
    expect(tiedRequirementIds(s.db, s.rfp_id)).toEqual(new Set([s.audit.requirement_id]));
    expect(takeOffExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, actor_id: "joana.neal" }).ok).toBe(true);
    expect(exhibitsOf(s.db, s.rfp_id)).toEqual([]);
    expect(tiedRequirementIds(s.db, s.rfp_id).size).toBe(0);
    expect(putBackExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, actor_id: "joana.neal" }).ok).toBe(true);
    expect(exhibitsOf(s.db, s.rfp_id).map((e) => e.ties.map((t) => t.label))).toEqual([["3.3"]]);
  });

  it("puts a new version in use everywhere, keeps the old one, and can go back to it", () => {
    const s = setup();
    const id = add(s, "Audit 2025.pdf", s.audit.requirement_id);
    const first = exhibitsOf(s.db, s.rfp_id)[0].version.version_id;
    const r = addVersion(s.db, { rfp_id: s.rfp_id, exhibit_id: id, actor_id: "joana.neal", name: "Audit 2026.pdf", bytes: Buffer.from("%PDF-1.4\n%2026\n"), how: "upload" });
    expect(r, r.message).toMatchObject({ ok: true });
    const now = exhibitsOf(s.db, s.rfp_id)[0];
    expect([now.name, now.version.n, now.versions]).toEqual(["Audit 2026.pdf", 2, 2]);
    expect(versionsOf(s.db, id).map((v) => v.n)).toEqual([2, 1]);
    for (const v of versionsOf(s.db, id)) expect(versionBytes(v)?.length).toBeGreaterThan(0);
    expect(restoreVersion(s.db, { rfp_id: s.rfp_id, exhibit_id: id, version_id: first, actor_id: "joana.neal" }).ok).toBe(true);
    expect(exhibitsOf(s.db, s.rfp_id)[0].name).toBe("Audit 2025.pdf");
  });
});

describe("a File upload row (D-222)", () => {
  it("is never drafted, and counts as done once an exhibit is tied to it", () => {
    const s = setup();
    expect(requirementsNeedingDraft(s.db, s.rfp_id).map((r) => r.requirement_id)).not.toContain(s.audit.requirement_id);
    const row = () => answerRows(s.db, s.rfp_id, [s.audit.requirement_id]).find((r) => r.requirement_id === s.audit.requirement_id)!;
    expect([row().slot, filterOf(row())]).toEqual(["empty", "todraft"]);
    expect(exportPage(s.db, s.rfp_id)!.approvedCount).toBe(0);

    const id = add(s, "Audit.pdf", s.audit.requirement_id);
    expect([row().slot, filterOf(row())]).toEqual(["filled", "approved"]);
    expect(exportPage(s.db, s.rfp_id)!.approvedCount).toBe(1);
    const c = doneCounts(s.db, s.rfp_id);
    expect(c.questions - c.done).toBe(2);

    // Taken off the RFP, its tie no longer fills the slot.
    takeOffExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, actor_id: "joana.neal" });
    expect(row().slot).toBe("empty");
  });
});

/** A finished turn of Joana's on the RFP, and Joana as Ask acting on it. */
function turnOf(db: Db, rfp_id: string): { turn_id: string; asAsk: Principal } {
  const base: Principal = { ...JOANA, via: "ask", correlation_id: "ask.joana.neal" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Exhibits" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Add the SOC 2 report." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } };
}

const run = async (db: Db, name: keyof typeof REGISTRY, principal: Principal, input: unknown) => {
  const result = await runAction(REGISTRY[name] as unknown as ActionDef, principal, input, { db });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
};

/** What the pages an exhibit shows on read, through Ask's own views. */
async function pages(db: Db, rfp_id: string) {
  const reader: Principal = { ...JOANA, via: "ask", correlation_id: "read" };
  const out: Record<string, unknown> = {};
  for (const p of [`/rfps/${rfp_id}/exhibits`, `/rfps/${rfp_id}/drafting`, `/rfps/${rfp_id}`]) {
    const read = await readView(db, reader, p);
    expect(read, p).toMatchObject({ ok: true });
    out[p] = (read as { data: unknown }).data;
  }
  return out;
}

describe("tying an exhibit to a requirement, and untying it", () => {
  const card = (s: ReturnType<typeof setup>, name: "exhibit_tie" | "exhibit_untie", exhibit_id: string) =>
    (REGISTRY[name] as ActionDef).preview!({ rfp_id: s.rfp_id, exhibit_id, requirement_id: s.audit.requirement_id }, { db: s.db, principal: { ...JOANA, via: "button", correlation_id: "tie" } });

  it("each card says its own act, and refuses the one that would change nothing", async () => {
    const s = setup();
    const loose = add(s, "Org chart.pdf");
    const tied = add(s, "Audit.pdf", s.audit.requirement_id);
    expect(await card(s, "exhibit_tie", loose)).toMatchObject({ says: 'Tie "Org chart.pdf" to 3.3' });
    expect(await card(s, "exhibit_untie", tied)).toMatchObject({ says: 'Untie "Audit.pdf" from 3.3' });
    expect(await card(s, "exhibit_tie", tied)).toMatchObject({ ok: false, message: 'Nothing changed: "Audit.pdf" is already tied to 3.3.' });
    expect(await card(s, "exhibit_untie", loose)).toMatchObject({ ok: false, message: 'Nothing changed: "Org chart.pdf" is not tied to 3.3.' });
  });
});

/**
 * Undo this turn on exhibits (undo.test.ts's OWN_FILE). Files are never deleted and a tie keeps its
 * history, so a reversed act leaves its rows marked (taken off, untied) rather than gone: what is
 * held here is that every page reads as it did, and every event the act wrote is reversed.
 */
describe("Undo this turn on exhibits", () => {
  const CASES: Record<string, { before?: (s: ReturnType<typeof setup>) => Record<string, string>; input: (s: ReturnType<typeof setup>, ids: Record<string, string>) => Record<string, unknown> }> = {
    exhibit_add_from_library: { input: (s) => ({ rfp_id: s.rfp_id, content_item_ids: [s.soc.content_item_id], requirement_id: s.audit.requirement_id }) },
    exhibit_tie: { before: (s) => ({ id: add(s, "Org chart.pdf") }), input: (s, ids) => ({ rfp_id: s.rfp_id, exhibit_id: ids.id, requirement_id: s.audit.requirement_id }) },
    exhibit_untie: { before: (s) => ({ id: add(s, "Audit.pdf", s.audit.requirement_id) }), input: (s, ids) => ({ rfp_id: s.rfp_id, exhibit_id: ids.id, requirement_id: s.audit.requirement_id }) },
    exhibit_take_off: { before: (s) => ({ id: add(s, "Audit.pdf", s.audit.requirement_id) }), input: (s, ids) => ({ rfp_id: s.rfp_id, exhibit_id: ids.id }) },
    exhibit_put_back: {
      before: (s) => {
        const id = add(s, "Audit.pdf", s.audit.requirement_id);
        takeOffExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, actor_id: "joana.neal" });
        return { id };
      },
      input: (s, ids) => ({ rfp_id: s.rfp_id, exhibit_id: ids.id }),
    },
    exhibit_use_version: {
      before: (s) => {
        const id = add(s, "Audit 2025.pdf", s.audit.requirement_id);
        const first = exhibitsOf(s.db, s.rfp_id)[0].version.version_id;
        addVersion(s.db, { rfp_id: s.rfp_id, exhibit_id: id, actor_id: "joana.neal", name: "Audit 2026.pdf", bytes: PDF, how: "upload" });
        return { id, first };
      },
      input: (s, ids) => ({ rfp_id: s.rfp_id, exhibit_id: ids.id, version_id: ids.first }),
    },
  };

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: Undo this turn puts every page back as it was, reversing each event the act wrote`, async () => {
      const s = setup();
      const ids = c.before?.(s) ?? {};
      const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
      const before = await pages(s.db, s.rfp_id);
      const logBefore = s.db.select().from(S.workflow_events).all().length;
      await run(s.db, name as keyof typeof REGISTRY, asAsk, c.input(s, ids));
      const wrote = s.db.select().from(S.workflow_events).all().slice(logBefore);
      expect(wrote.length).toBeGreaterThan(0);
      expect(await pages(s.db, s.rfp_id)).not.toEqual(before);

      vi.stubEnv("ASK_ACTS", "");
      const undone = undoTurn(s.db, { ...JOANA, via: "button", correlation_id: "undo-1" }, turn_id);
      expect(undone).toMatchObject({ ok: true, kept: [] });
      expect(await pages(s.db, s.rfp_id)).toEqual(before);
      const reversals = s.db.select().from(S.workflow_events).all().slice(logBefore + wrote.length);
      expect(reversals.map((e) => e.metadata.reverses).sort()).toEqual(wrote.map((e) => e.event_id).sort());
    });
  }

  it("leaves an exhibit someone has tied again since, as they left it", async () => {
    const s = setup();
    const id = add(s, "Audit.pdf", s.audit.requirement_id);
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "exhibit_untie", asAsk, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id });
    tieExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id, actor_id: "joana.neal" });
    const undone = undoTurn(s.db, { ...JOANA, via: "button", correlation_id: "undo-1" }, turn_id);
    expect(undone).toMatchObject({ ok: false });
    expect(s.db.select().from(S.exhibit_ties).where(eq(S.exhibit_ties.exhibit_id, id)).all().filter((t) => !t.untied_at)).toHaveLength(1);
  });

  it("D-528: the tie that fills the last slot starts final QA, and Undo this turn moves it back with the tie; untie and tie again do the same", async () => {
    const s = setup();
    vi.stubEnv("FINAL_QA_START", "itself");
    const lifecycle = () => s.db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).get()!.lifecycle_state;
    for (const q of [s.security, s.reports]) s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id: q.requirement_id, response_text: "Yes.", status: "approved" }).run();
    const id = add(s, "Audit 2026.pdf");
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    const logBefore = s.db.select().from(S.workflow_events).all().length;
    await run(s.db, "exhibit_tie", asAsk, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id });
    expect(lifecycle()).toBe("final_qa");
    const wrote = s.db.select().from(S.workflow_events).all().slice(logBefore);
    expect(wrote.map((e) => [e.event_type, e.actor_id])).toEqual([
      ["exhibit.tied", "joana.neal"],
      ["final_qa.started", "joana.neal"],
    ]);

    vi.stubEnv("ASK_ACTS", "");
    expect(undoTurn(s.db, { ...JOANA, via: "button", correlation_id: "undo-1" }, turn_id)).toMatchObject({ ok: true, kept: [] });
    expect(lifecycle()).toBe("drafting");
    const reversals = s.db.select().from(S.workflow_events).all().slice(logBefore + wrote.length);
    expect(reversals.map((e) => e.metadata.reverses).sort()).toEqual(wrote.map((e) => e.event_id).sort());

    // Tied by a press, then untied: the untie moves it back, as Undo did.
    tieExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id, actor_id: "joana.neal" });
    expect(lifecycle()).toBe("final_qa");
    untieExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id, actor_id: "joana.neal" });
    expect(lifecycle()).toBe("drafting");

    // Ask unties a tie that started final QA, and Undo this turn ties it again, which starts final QA again.
    tieExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id, actor_id: "joana.neal" });
    const second = turnOf(s.db, s.rfp_id);
    vi.stubEnv("ASK_ACTS", "on");
    await run(s.db, "exhibit_untie", second.asAsk, { rfp_id: s.rfp_id, exhibit_id: id, requirement_id: s.audit.requirement_id });
    expect(lifecycle()).toBe("drafting");
    vi.stubEnv("ASK_ACTS", "");
    expect(undoTurn(s.db, { ...JOANA, via: "button", correlation_id: "undo-2" }, second.turn_id)).toMatchObject({ ok: true, kept: [] });
    expect(lifecycle()).toBe("final_qa");
  });
});
