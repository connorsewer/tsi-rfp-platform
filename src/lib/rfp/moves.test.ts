import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { RFP_LIFECYCLE_STATE, type RfpLifecycleState } from "@/lib/domain/enums";
import { MoveRefused, transition } from "@/lib/decide/context";
import { recordOutcome, recordReceipt, resolveOutcomeMismatch } from "@/lib/export/submission";
import { runExtraction } from "@/lib/extract/run";
import { classified, createExtractStubGateway, passageClass } from "@/lib/extract/stub-gateway";
import { subLine } from "@/lib/activity/activity-view";
import { closeRfp, reopenRfp } from "./close";
import { settlePastDeadline } from "./past-deadline";
import { canMove, isPersonActor, MODULES, MOVES, type Move, type MoveName } from "./moves";
import { stageDrift } from "./stage-drift";

function rfpAt(db: Db, lifecycle_state: RfpLifecycleState): string {
  return db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County Collections", issuer_name: "Harbor County", lifecycle_state }).returning().get().rfp_id;
}
const stage = (db: Db, rfp_id: string) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state;
const events = (db: Db, rfp_id: string) => db.select().from(S.workflow_events).where(eq(S.workflow_events.rfp_id, rfp_id)).all();

describe("the list of moves (D-437)", () => {
  it("allows each caller its own moves only, and refuses a jump nothing makes", () => {
    expect(canMove("package_acquisition", "package_ready", "package_ready")).toBe(true);
    expect(canMove("decision_pending", "pursue_approved", "pursue")).toBe(true);
    expect(canMove("no_pursue_closed", "pursue_approved", "decision_revision")).toBe(true);
    expect(canMove("submission_ready", "submission_ready", "authorize")).toBe(true);
    expect(canMove("drafting", "awaiting_outcome", "receipt")).toBe(true);
    expect(canMove("lost_closed", "won_closed", "outcome")).toBe(true);
    expect(canMove("won_closed", "drafting", "reopen")).toBe(true);
    expect(canMove("pursue_approved", "planning", "tier")).toBe(false);
    expect(canMove("tier_assigned", "drafting", "kickoff")).toBe(false);
    expect(canMove("drafting", "submitted", "receipt")).toBe(false);
    // A receipt never borrows the past-deadline move, though both land on Submitted.
    expect(canMove("planning", "awaiting_outcome", "past_deadline")).toBe(true);
    expect(canMove("planning", "awaiting_outcome", "receipt")).toBe(false);
    expect(canMove("won_closed", "analysis_in_progress", "analysis")).toBe(false);
    // The CRM: anywhere it places on an RFP no person worked on; on a worked one only forward, never from closed.
    expect(canMove("drafting", "decision_pending", "crm")).toBe(true);
    expect(canMove("drafting", "decision_pending", "crm_forward")).toBe(false);
    expect(canMove("drafting", "awaiting_outcome", "crm_forward")).toBe(true);
    expect(canMove("lost_closed", "won_closed", "crm_forward")).toBe(false);
  });

  it("names only real states, and every move on the list is used by its caller", () => {
    const states = new Set<string>(RFP_LIFECYCLE_STATE);
    const list = Object.entries(MOVES) as Array<[MoveName, Move]>;
    for (const [, m] of list) for (const s of [...m.from, ...m.to]) expect(states.has(s)).toBe(true);
    // Every name on the list appears as `move: "<name>"` in the code that makes it.
    const root = join(process.cwd(), "src", "lib");
    const code = (function all(dir: string): string {
      return readdirSync(dir).map((n) => (statSync(join(dir, n)).isDirectory() ? all(join(dir, n)) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? readFileSync(join(dir, n), "utf8") : "")).join("\n");
    })(root);
    for (const [name] of list) expect(code.includes(`"${name}"`), name).toBe(true);
  });

  it("refuses a move not on the list in the header's words, and writes nothing", () => {
    const db = openDb(":memory:");
    const rfp_id = rfpAt(db, "drafting");
    expect(() => transition(db, { rfp_id, move: "receipt", from: "drafting", to: "submitted", correlation_id: "c", actor_id: "nikki.parker", actor_type: "user", reason: "x" })).toThrow(
      "This RFP is in Draft, so it cannot move to Submitted from here. Ask a super admin.",
    );
    expect(stage(db, rfp_id)).toBe("drafting");
    expect(events(db, rfp_id)).toHaveLength(0);
  });

  it("refuses a stale move: someone else moved it", () => {
    const db = openDb(":memory:");
    const rfp_id = rfpAt(db, "drafting");
    transition(db, { rfp_id, move: "final_qa", from: "drafting", to: "final_qa", correlation_id: "c", actor_id: "nikki.parker", actor_type: "user", reason: "x" });
    expect(() => transition(db, { rfp_id, move: "final_qa", from: "drafting", to: "final_qa", correlation_id: "c", actor_id: "neil.reforsado", actor_type: "user", reason: "x" })).toThrow(
      "This RFP is in Review now, not in Draft. Someone else moved it. Open the RFP again to see where it is now.",
    );
  });

  it("rolls back the press's own row when its move is refused: a receipt from the wrong stage leaves no receipt and no event", () => {
    const db = openDb(":memory:");
    const rfp_id = rfpAt(db, "planning");
    db.insert(S.submission_authorizations).values({ rfp_id, package_version: "v1", package_checksum: "x", submission_method: "portal", authorized_by: "nikki.parker", conditions: [] }).run();
    const r = recordReceipt(db, { rfp_id, submitted_by: "nikki.parker", submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] });
    expect(r).toEqual({ ok: false, error: "This RFP is in Plan & assign, so it cannot move to Submitted from here. Ask a super admin." });
    expect(db.select().from(S.submission_receipts).all()).toHaveLength(0);
    expect(events(db, rfp_id)).toHaveLength(0);
  });

  it("writes one line per press: the receipt's own event carries the stage move, with no rfp.state_changed beside it", () => {
    const db = openDb(":memory:");
    const rfp_id = rfpAt(db, "submission_ready");
    db.insert(S.submission_authorizations).values({ rfp_id, package_version: "v1", package_checksum: "x", submission_method: "portal", authorized_by: "nikki.parker", conditions: [] }).run();
    const r = recordReceipt(db, { rfp_id, submitted_by: "nikki.parker", submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] });
    expect(r.ok).toBe(true);
    expect(events(db, rfp_id).map((e) => [e.event_type, e.previous_state, e.new_state])).toEqual([["submission.receipt_recorded", "submission_ready", "awaiting_outcome"]]);
    const o = recordOutcome(db, { rfp_id, deal_status: "Won", final_outcome: "won", confirmed_by: "nikki.parker" });
    expect(o.ok).toBe(true);
    expect(events(db, rfp_id).map((e) => e.event_type)).toEqual(["submission.receipt_recorded", "outcome.recorded"]);
    expect(stage(db, rfp_id)).toBe("won_closed");
  });

  it("reads a person's actor id from the id, never the stored actor type", () => {
    expect(isPersonActor("nikki.parker")).toBe(true);
    for (const id of ["system", "agent.helper", "crm.sync", "zoho.import", "extract.runExtraction", "decide.recordBidDecision", "ai-gateway", "selfcheck", "retention"]) expect(isPersonActor(id)).toBe(false);
  });

  it("knows every module in src/lib, so a new module's own id never counts as a person", () => {
    const lib = join(process.cwd(), "src", "lib");
    const dirs = readdirSync(lib).filter((n) => statSync(join(lib, n)).isDirectory());
    expect(dirs.filter((d) => !(MODULES as readonly string[]).includes(d))).toEqual([]);
  });
});

describe("one writer of lifecycle_state (D-437 guard)", () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === "evals" ? [] : sources(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/selfcheck|fixture/.test(name) ? [path] : [];
    });
  }
  // An ORM update that sets the stage, or raw SQL that does. Inserting a new RFP is allowed.
  const ORM = /\.set\(\s*\{[^}]*\blifecycle_state\s*:/;
  const RAW = /update\s+rfp_opportunities\s+set\b[^;`]*\blifecycle_state\b/i;
  const ASSIGN = /Object\.assign\([^)]*\{[^}]*\blifecycle_state\s*:/;

  it("fails when a file other than transition() writes the stage", () => {
    const root = process.cwd();
    const offenders = [...sources(join(root, "src")), ...sources(join(root, "scripts"))]
      .map((f) => relative(root, f).replaceAll("\\", "/"))
      .filter((f) => f !== "src/lib/decide/context.ts")
      .filter((f) => {
        const text = readFileSync(join(root, f), "utf8");
        return ORM.test(text) || RAW.test(text) || ASSIGN.test(text);
      });
    expect(offenders).toEqual([]);
  });

  it("catches each form it looks for", () => {
    expect(ORM.test(`db.update(rfp_opportunities).set({ next_action: null, lifecycle_state: "drafting" })`)).toBe(true);
    expect(RAW.test("update rfp_opportunities set blocker = null, lifecycle_state = 'drafting' where rfp_id = ?")).toBe(true);
    expect(ASSIGN.test(`Object.assign(patch, { lifecycle_state: p.lifecycle_state })`)).toBe(true);
    expect(ORM.test(`db.insert(rfp_opportunities).values({ lifecycle_state: "drafting" })`)).toBe(false);
  });
});

describe("Reopen keeps its rules for each kind of close (D-437)", () => {
  const setup = (lifecycle_state: RfpLifecycleState = "drafting") => {
    const db = openDb(":memory:");
    return { db, rfp_id: rfpAt(db, lifecycle_state) };
  };

  it.each(["withdrawn", "cancelled", "duplicate"] as const)("reopens a close by hand (%s)", (reason) => {
    const { db, rfp_id } = setup();
    const keep = reason === "duplicate" ? rfpAt(db, "drafting") : undefined;
    expect(closeRfp(db, { rfp_id, reason, note: "Said so.", actor_id: "nikki.parker", keep_rfp_id: keep }).ok).toBe(true);
    expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(stage(db, rfp_id)).toBe("drafting");
  });

  it.each(["no_bid", "withdrawn"] as const)("reopens a past deadline closed as %s", (choice) => {
    const { db, rfp_id } = setup();
    expect(settlePastDeadline(db, { rfp_id, choice, note: "", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" }).ok).toBe(true);
  });

  it("does not reopen a close by the CRM, as a CRM duplicate, by an outcome or by a mismatch resolution", () => {
    const refusal = "Only an RFP closed by hand can be reopened here. An outcome is changed from Debrief.";
    {
      const { db, rfp_id } = setup();
      transition(db, { rfp_id, from: "drafting", to: "lost_closed", move: "crm", correlation_id: "c", actor_id: "crm.sync", actor_type: "integration", reason: "The CRM's Status is Submitted.", metadata: { via: "zoho_import" } });
      expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" }).message).toBe(refusal);
    }
    {
      const { db, rfp_id } = setup();
      transition(db, { rfp_id, from: "drafting", to: "cancelled_closed", move: "crm_duplicate", correlation_id: "c", actor_id: "crm.sync", actor_type: "integration", reason: "duplicate", metadata: { via: "zoho_import", close_reason: "duplicate" } });
      expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" }).message).toBe(refusal);
    }
    {
      const { db, rfp_id } = setup("awaiting_outcome");
      expect(recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "lost", confirmed_by: "nikki.parker" }).ok).toBe(true);
      expect(stage(db, rfp_id)).toBe("lost_closed");
      expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" }).message).toBe(refusal);
    }
    {
      const { db, rfp_id } = setup("awaiting_outcome");
      expect(recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "won", confirmed_by: "nikki.parker" }).ok).toBe(true);
      expect(resolveOutcomeMismatch(db, { rfp_id, final_outcome: "won", reason: "The award letter says won.", resolved_by: "nikki.parker" }).ok).toBe(true);
      expect(stage(db, rfp_id)).toBe("won_closed");
      expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" }).message).toBe(refusal);
    }
  });

  it("still reopens a hand close after an outcome recorded on it kept the stage", () => {
    const { db, rfp_id } = setup();
    closeRfp(db, { rfp_id, reason: "withdrawn", note: "We stepped back.", actor_id: "nikki.parker" });
    // The CRM's side is blank, so the outcome waits and the RFP stays where it is.
    expect(recordOutcome(db, { rfp_id, deal_status: null, final_outcome: "withdrawn", confirmed_by: "nikki.parker" }).ok).toBe(true);
    expect(reopenRfp(db, { rfp_id, actor_id: "nikki.parker" }).ok).toBe(true);
  });
});

describe("the package read compares against the stage it set (D-437)", () => {
  function readable(lifecycle_state: RfpLifecycleState) {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", package_completeness_state: "complete_attested", lifecycle_state }).returning().get().rfp_id;
    const item = db
      .insert(S.package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "unused", document_type: "solicitation" })
      .returning()
      .get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text: "[page 1] Submit a signed Purchasing Affidavit.", char_count: 40 }).run();
    const decomposed = classified([passageClass("P1", { kind: "instruction" })], [{ name: "Purchasing Affidavit", passages: ["P1"] }]);
    return { db, rfp_id, decomposed };
  }

  it("moves package ready to analysis when nothing moved it meanwhile", async () => {
    const { db, rfp_id, decomposed } = readable("package_ready");
    const r = await runExtraction(db, createExtractStubGateway({ outputs: { "AI-TASK-036": decomposed } }), rfp_id, "c-1");
    expect(r.ok).toBe(true);
    expect(stage(db, rfp_id)).toBe("analysis_in_progress");
  });

  it("leaves an RFP closed while the model read closed, and the job still succeeds", async () => {
    const { db, rfp_id, decomposed } = readable("package_ready");
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-036": decomposed,
        // Someone closes it while the forms are read.
        "AI-TASK-033": () => {
          closeRfp(db, { rfp_id, reason: "cancelled", note: "The issuer cancelled it.", actor_id: "nikki.parker" });
          throw new Error("down");
        },
      },
    });
    const r = await runExtraction(db, gateway, rfp_id, "c-1");
    expect(r.ok).toBe(true);
    expect(stage(db, rfp_id)).toBe("cancelled_closed");
    expect(db.select().from(S.jobs).get()?.status).toBe("succeeded");
  });

  it("leaves an RFP in Draft where it is when its package is read again", async () => {
    const { db, rfp_id, decomposed } = readable("drafting");
    await runExtraction(db, createExtractStubGateway({ outputs: { "AI-TASK-036": decomposed } }), rfp_id, "c-1");
    expect(stage(db, rfp_id)).toBe("drafting");
  });
});

describe("Activity's stage sub-line (D-437)", () => {
  it("reads in the header's words, with no line for a press that kept the stage", () => {
    expect(subLine({ event_type: "final_qa.started", previous_state: "drafting", new_state: "final_qa" })).toEqual({ from: "Draft", to: "Review" });
    expect(subLine({ event_type: "submission.authorized", previous_state: "final_qa", new_state: "submission_ready" })).toEqual({ from: "Review", to: "Submit" });
    expect(subLine({ event_type: "submission.receipt_recorded", previous_state: "submission_ready", new_state: "awaiting_outcome" })).toEqual({ from: "Submit", to: "Submitted" });
    expect(subLine({ event_type: "outcome.recorded", previous_state: "awaiting_outcome", new_state: "won_closed" })).toEqual({ from: "Submitted", to: "Closed (won)" });
    expect(subLine({ event_type: "rfp.state_changed", previous_state: "planning", new_state: "drafting" })).toEqual({ from: "Plan & assign", to: "Draft" });
    expect(subLine({ event_type: "submission.authorized", previous_state: "submission_ready", new_state: "submission_ready" })).toBeNull();
    // Two steps inside one stage read by their own labels.
    expect(subLine({ event_type: "rfp.state_changed", previous_state: "pursue_approved", new_state: "tier_assigned" })?.from).not.toBe("Plan & assign");
  });
});

describe("stage drift (D-437, read only)", () => {
  it("lists a stage with no event behind it and a move back to analysis, practice RFPs apart, and leaves out RFPs with no stage event", () => {
    const db = openDb(":memory:");
    const silent = rfpAt(db, "decision_pending");
    transition(db, { rfp_id: silent, move: "pursue", from: "decision_pending", to: "pursue_approved", correlation_id: "c", actor_id: "pat.lead", actor_type: "user", reason: "We bid" });
    // The old CRM write: the stage went back with no event.
    db.run(`update rfp_opportunities set lifecycle_state = 'decision_pending' where rfp_id = '${silent}'`);
    const back = rfpAt(db, "drafting");
    db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: back, event_type: "rfp.state_changed", actor_type: "system", actor_id: "extract.runExtraction", previous_state: "won_closed", new_state: "analysis_in_progress", metadata: {} }).run();
    db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: back, event_type: "rfp.state_changed", actor_type: "user", actor_id: "nikki.parker", previous_state: "analysis_in_progress", new_state: "drafting", metadata: {} }).run();
    rfpAt(db, "awaiting_outcome");
    const raw = (db as unknown as { $client: Database.Database }).$client;
    const { silent: s, backToAnalysis: b } = stageDrift(raw);
    expect(s.map((r) => [r.rfp_id, r.stage, r.recorded])).toEqual([[silent, "decision_pending", "pursue_approved"]]);
    expect(b.map((r) => [r.rfp_id, r.recorded])).toEqual([[back, "won_closed"]]);
    expect(s[0].practice).toBe(false);
  });

  it("finds a silent reset that a later CRM move hid, as a gap in the chain", () => {
    const db = openDb(":memory:");
    const id = rfpAt(db, "decision_pending");
    transition(db, { rfp_id: id, move: "pursue", from: "decision_pending", to: "pursue_approved", correlation_id: "c", actor_id: "pat.lead", actor_type: "user", reason: "We bid" });
    // The old CRM write: the stage went back with no event.
    db.run(`update rfp_opportunities set lifecycle_state = 'decision_pending' where rfp_id = '${id}'`);
    // A later real CRM change, recorded, from the stage the reset left.
    transition(db, { rfp_id: id, move: "crm", from: "decision_pending", to: "awaiting_outcome", correlation_id: "c", actor_id: "crm.sync", actor_type: "system", reason: null });
    const raw = (db as unknown as { $client: Database.Database }).$client;
    const { silent: s, chainGaps: g } = stageDrift(raw);
    // The stage matches the last move, so check 1 sees nothing. The chain does.
    expect(s).toEqual([]);
    expect(g.map((r) => [r.rfp_id, r.recorded, r.found, r.stage])).toEqual([[id, "pursue_approved", "decision_pending", "awaiting_outcome"]]);
  });

  it("finds no gap in an RFP whose stage events join up", () => {
    const db = openDb(":memory:");
    const id = rfpAt(db, "decision_pending");
    transition(db, { rfp_id: id, move: "pursue", from: "decision_pending", to: "pursue_approved", correlation_id: "c", actor_id: "pat.lead", actor_type: "user", reason: "We bid" });
    transition(db, { rfp_id: id, move: "tier", from: "pursue_approved", to: "tier_assigned", correlation_id: "c", actor_id: "pat.lead", actor_type: "user", reason: null });
    const raw = (db as unknown as { $client: Database.Database }).$client;
    expect(stageDrift(raw).chainGaps).toEqual([]);
  });
});

it("MoveRefused is an Error the acts catch", () => {
  expect(new MoveRefused("x")).toBeInstanceOf(Error);
});
