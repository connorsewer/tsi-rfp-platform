import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { refusal } from "@/lib/actions/refusals";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { proposalSettings } from "./build";
import { changedSince } from "./changed";
import { PROPOSAL_ACTIONS, PROSE_FIELDS } from "./proposal-actions";

// Draft › Proposal's Save, defined once. Ask may act here (ASK_ACTS on top of ASK and CSP=enforce).
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const BUTTON: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "button", correlation_id: "b-1" };
const ASK: Principal = { ...BUTTON, via: "ask", correlation_id: "ask.joanna.neal.t1" };
const SAVE = PROPOSAL_ACTIONS.proposal_save_choices as unknown as ActionDef;

function setup(state = "drafting") {
  const db: Db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-joanna", name: "Joanna Neal" }).run();
  const rfp_id = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Collections Services", issuer_name: "Saskatchewan Government Insurance", line_of_business: "HCRCM", lifecycle_state: state as never })
    .returning()
    .get().rfp_id;
  return { db, rfp_id };
}

const prose = refusal("proposal_prose");

describe("the proposal's own sentences", () => {
  for (const field of PROSE_FIELDS)
    it(`${field}: Ask is refused at the card and at the run, in the same words, and nothing is saved`, async () => {
      const { db, rfp_id } = setup();
      const input = { rfp_id, fields: { [field]: "TSI recovers more, at lower cost, than anyone." } };
      expect(await mintCard(db, SAVE, ASK, input)).toEqual(prose);
      expect(await runAction(SAVE, ASK, input, { db })).toEqual(prose);
      expect(db.select().from(S.workflow_events).all().filter((e) => e.event_type === "proposal.settings_saved")).toEqual([]);
      expect(db.select().from(S.proposed_changes).all()).toEqual([]);
    });

  it("are refused alongside a short field too, so a card never carries one", async () => {
    const { db, rfp_id } = setup();
    expect(await mintCard(db, SAVE, ASK, { rfp_id, fields: { buyer_name: "Dana Ruiz", summary: "We recover more." } })).toEqual(prose);
  });

  it("are the page's to save, as they always were", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(SAVE, BUTTON, { rfp_id, fields: { summary: "We recover more." } }, { db })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings.fields.summary).toBe("We recover more.");
  });

  it("are refused with the page to type them on", () => {
    expect(prose).toMatchObject({ ok: false, code: "not_allowed", message: "The proposal's details were not saved: its own sentences are a person's to write. Type them on Draft › Proposal." });
  });
});

describe("the short fields on a card", () => {
  it("show each change's whole text, before and after", async () => {
    const { db, rfp_id } = setup();
    const salutation = "Dear Ms. Ruiz and the members of the Saskatchewan Government Insurance evaluation committee,";
    const card = await mintCard(db, SAVE, ASK, { rfp_id, fields: { buyer_name: "Dana Ruiz", salutation, signer_name: null } });
    expect(card).toMatchObject({ ok: true, says: `Save the branded proposal with the buyer's contact “Dana Ruiz”, the letter's greeting “${salutation}”` });
    const row = db.select().from(S.proposed_changes).get()!;
    const before = proposalSettings(db, rfp_id).settings.fields;
    expect(row.preview).toMatchObject({
      shows: {
        changes: [
          { what: "the buyer's contact", from: before.buyer_name, to: "Dana Ruiz" },
          { what: "the letter's greeting", from: before.salutation, to: salutation },
        ],
      },
    });
  });

  it("keep every choice the input does not name", async () => {
    const { db, rfp_id } = setup();
    await runAction(SAVE, BUTTON, { rfp_id, cover: "full_bleed", fields: { summary: "We recover more." } }, { db });
    expect(await runAction(SAVE, ASK, { rfp_id, fields: { buyer_name: "Dana Ruiz" } }, { db })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings).toMatchObject({ cover: "full_bleed", fields: { summary: "We recover more.", buyer_name: "Dana Ruiz" } });
  });

  it("are refused when nothing would change, and before the proposal opens", async () => {
    const open = setup();
    const { fields } = proposalSettings(open.db, open.rfp_id).settings;
    expect(await mintCard(open.db, SAVE, ASK, { rfp_id: open.rfp_id, fields: { buyer_name: fields.buyer_name } })).toMatchObject({ ok: false, message: "Those are the proposal's details already." });
    const shut = setup("planning");
    expect(await mintCard(shut.db, SAVE, ASK, { rfp_id: shut.rfp_id, cover: "full_bleed" })).toMatchObject({ ok: false, message: "The proposal opens once the support tier is set on Plan & assign." });
  });
});

describe("the executive summary choice (D-265)", () => {
  it("can be said alone before the proposal opens, by the button or by Ask on a card", async () => {
    const { db, rfp_id } = setup("triage");
    expect(await runAction(SAVE, BUTTON, { rfp_id, summary_on: true, summary_pages: 2 }, { db })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings.summary).toEqual({ on: true, pages: 2 });
    // 0 is no limit.
    expect(await runAction(SAVE, BUTTON, { rfp_id, summary_pages: 0 }, { db })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings.summary).toEqual({ on: true, pages: null });
    const card = await mintCard(db, SAVE, ASK, { rfp_id, summary_on: false });
    expect(card).toMatchObject({ ok: true });
  });

  it("does not open the rest of the proposal before Plan & assign is done", async () => {
    const { db, rfp_id } = setup("triage");
    expect(await runAction(SAVE, BUTTON, { rfp_id, summary_on: true, fields: { response_title: "Recovery" } }, { db })).toMatchObject({ ok: false });
    expect(proposalSettings(db, rfp_id).settings.summary).toBeUndefined();
  });
});

describe("two pages open on one proposal (D-265 autosave)", () => {
  it("each save sends only what its page changed, so neither puts back what the other saved", async () => {
    const { db, rfp_id } = setup();
    const settings = proposalSettings(db, rfp_id).settings;
    const loaded = { ...settings, fields: { ...settings.fields } as Record<string, string> };
    // Joanna's tab changes the cover; Neil's tab, loaded at the same moment, types the buyer's contact.
    const joanna = changedSince(loaded, { ...loaded, cover: "full_bleed" });
    const neil = changedSince(loaded, { ...loaded, fields: { ...loaded.fields, buyer_name: "Dana Ruiz" } });
    expect(joanna).toEqual({ cover: "full_bleed" });
    expect(neil).toEqual({ fields: { buyer_name: "Dana Ruiz" } });
    expect(await runAction(SAVE, BUTTON, { rfp_id, ...joanna }, { db })).toMatchObject({ ok: true });
    expect(await runAction(SAVE, BUTTON, { rfp_id, ...neil }, { db })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings).toMatchObject({ cover: "full_bleed", fields: { buyer_name: "Dana Ruiz" } });
  });

  it("sends nothing when the page is back where it loaded, and the summary only once a person changed it", () => {
    const loaded = { template: "tsi", cover: "standard", lockup: "a", answers: "latest", fields: { buyer_name: "Dana Ruiz" } };
    expect(changedSince(loaded, { ...loaded, fields: { buyer_name: "Dana Ruiz" } })).toEqual({});
    expect(changedSince({ ...loaded, summary: { on: true, pages: 2 } }, { ...loaded, summary: { on: true, pages: 2 } })).toEqual({});
    expect(changedSince(loaded, { ...loaded, summary: { on: false, pages: null } })).toEqual({ summary: { on: false, pages: null } });
  });
});
