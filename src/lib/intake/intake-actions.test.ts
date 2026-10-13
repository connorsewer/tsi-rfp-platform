import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import { checkAction, runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { outside } from "@/lib/ask/untrusted";
import { intakeView } from "@/lib/ask/views/intake";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { isAgentReference, isAskReference } from "./intake-actions";
import { NEW_PERSON } from "./outcomes";

// Reading on arrival calls the model in the background; these tests read what the acts write, not that.
vi.mock("./auto-classify", () => ({ classifyInBackground: vi.fn(), isClassifying: () => false }));

// WO-ask, conversion slice D: Intake's acts, as Ask and a button run them.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask-1" };
const BUTTON: Principal = { ...JOANNA, via: "button", correlation_id: "b-1" };
const def = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

function setup() {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joanna", name: "Joanna Neal" },
      { person_id: "p-neil", name: "Neil Brooks", email: "neil@example.com" },
    ])
    .run();
  const item = db.insert(S.intake_events).values({ source_channel: "shared_mailbox", subject_line: "RFP: claims services for Acme Health", sender_name: "Acme Procurement" }).returning().get();
  const itemOf = (id = item.intake_event_id) => db.select().from(S.intake_events).where(eq(S.intake_events.intake_event_id, id)).get();
  return { db, id: item.intake_event_id, itemOf };
}

const NOTICE = {
  source_channel: "sales_forward",
  subject: "  RFP:  Medicaid billing for Lakeview County ",
  source_name: "Neil's forward",
  sender_name: "Lakeview County Purchasing",
  sender_email: "bids@lakeview.example.gov",
  portal_name: null,
  portal_url: null,
  notes: "Due in three weeks.",
  files: null,
};

describe("a notice Ask adds to Intake (intake_create)", () => {
  it("goes on a card that shows exactly the row the press writes, made from the person's words and marked as from Ask", async () => {
    const { db } = setup();
    const card = await mintCard(db, def("intake_create"), JOANNA, NOTICE);
    expect(card).toMatchObject({ ok: true, says: 'Add "RFP: Medicaid billing for Lakeview County" to Intake from Lakeview County Purchasing' });
    if (!card.ok) return;
    const shown = (await def("intake_create").preview!(NOTICE, { db, principal: JOANNA })) as { shows: Record<string, unknown>; from?: string };
    // What a sender wrote stays theirs, even typed in from Ask: the card says so.
    expect(shown.from).toBe("intake_email");
    expect(await press(db, { ...JOANNA, via: "button" }, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    const row = db.select().from(S.intake_events).where(eq(S.intake_events.subject_line, "RFP: Medicaid billing for Lakeview County")).get()!;
    expect(row).toMatchObject({
      source_channel: shown.shows.source_channel,
      subject_line: shown.shows.subject,
      source_name: shown.shows.source_name,
      sender_name: (shown.shows.sender as { name: string }).name,
      sender_email: (shown.shows.sender as { email: string }).email,
      portal_name: null,
      portal_url: null,
      raw_message_reference: `ask-turn:${JOANNA.correlation_id}`,
    });
    const created = db.select().from(S.workflow_events).where(eq(S.workflow_events.intake_event_id, row.intake_event_id)).get()!;
    // A card Ask made is Ask's whatever surface presses it, so what its press writes reads via Ask (WO-ask step 3, review H1).
    expect(created.metadata).toMatchObject({ notes: "Due in three weeks.", via: "ask", turn_id: JOANNA.correlation_id });
    // Ask reads the item it made as it reads any notice: the sender's words, labelled.
    const read = intakeView.read({ db, search: new URLSearchParams(), params: {} } as never) as { items: Array<{ subject: unknown }> };
    expect(read.items.map((i) => i.subject)).toContainEqual(outside("intake_email", "RFP: Medicaid billing for Lakeview County"));
  });

  it("never takes a file from Ask, and refuses a notice with no subject", async () => {
    const { db } = setup();
    expect(await checkAction(def("intake_create"), JOANNA, { ...NOTICE, files: [new File(["x"], "rfp.pdf")] }, db)).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("New intake button") });
    expect(await mintCard(db, def("intake_create"), JOANNA, { ...NOTICE, subject: "  " })).toMatchObject({ ok: false, message: "A subject is required, it is how duplicates are found." });
  });

  it("takes files from the page's button, and leaves its item unmarked", async () => {
    const { db } = setup();
    const r = (await runAction(def("intake_create"), BUTTON, { ...NOTICE, files: [] }, { db })) as { ok: boolean; intake_event_id: string };
    expect(r).toMatchObject({ ok: true });
    expect(db.select().from(S.intake_events).where(eq(S.intake_events.intake_event_id, r.intake_event_id)).get()?.raw_message_reference).toBeNull();
  });
});

describe("recording an intake outcome (intake_review)", () => {
  it("refuses routing to someone not on People, the new-person choice included", async () => {
    const { db, id, itemOf } = setup();
    for (const routed_to of ["p-nobody", NEW_PERSON]) {
      expect(await runAction(def("intake_review"), BUTTON, { intake_event_id: id, review_outcome: "routed", reason: "", routed_to }, { db })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("isn't on People") });
    }
    expect(itemOf()?.review_outcome).toBeNull();
  });

  it("hands the route link to the button alone", async () => {
    const { db, id } = setup();
    const atButton = await runAction(def("intake_review"), BUTTON, { intake_event_id: id, review_outcome: "routed", reason: "Claims is Neil's", routed_to: "p-neil" }, { db });
    expect(atButton).toMatchObject({ ok: true, share: { to: "Neil Brooks", path: expect.stringMatching(/^\/r\//) } });
    const again = await runAction(def("intake_route_link_again"), { ...BUTTON, via: "mcp", on_behalf_of: "joanna.neal" }, { intake_event_id: id }, { db });
    expect(again).toMatchObject({ ok: true });
    expect(JSON.stringify(again)).not.toContain("/r/");
  });

  it("asks why an item closes, and says what an outcome that moves files needs", async () => {
    const { db, id } = setup();
    expect(await def("intake_review").preview!({ intake_event_id: id, review_outcome: "passed_before_zoho", reason: "" }, { db, principal: JOANNA })).toMatchObject({ ok: false, message: "Closing an intake event needs a reason. Say why it is not a fit." });
    expect(await runAction(def("intake_review"), BUTTON, { intake_event_id: id, review_outcome: "added_to_rfp", reason: "" }, { db })).toMatchObject({ ok: false, message: expect.stringContaining("has its own fields") });
  });
});

describe("the other intake cards", () => {
  it("refuses a card for an item that is gone or already on an RFP", async () => {
    const { db, id } = setup();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Acme Health RFP", issuer_name: "Acme Health", lifecycle_state: "drafting" }).returning().get();
    expect(await mintCard(db, def("intake_classify"), JOANNA, { intake_event_id: "ie-gone" })).toMatchObject({ ok: false, message: expect.stringContaining("can't be found") });
    db.update(S.intake_events).set({ converted_rfp_id: rfp.rfp_id, review_outcome: "added_to_rfp" }).where(eq(S.intake_events.intake_event_id, id)).run();
    expect(await mintCard(db, def("intake_add_to_rfp"), JOANNA, { intake_event_id: id, rfp_id: rfp.rfp_id, reason: null })).toMatchObject({ ok: false, message: expect.stringContaining("already on an RFP") });
  });

  it("names the RFP a conversion makes, and refuses a card with nothing to read", async () => {
    const { db, id } = setup();
    expect(await mintCard(db, def("intake_convert"), JOANNA, { intake_event_id: id, rfp_name: "Acme Health claims RFP", issuer_name: "Acme Health", line_of_business: "HCRCM" })).toMatchObject({
      ok: true,
      says: 'Make the RFP "Acme Health claims RFP" from Acme Health out of "RFP: claims services for Acme Health"',
    });
    db.update(S.intake_events).set({ classification: "potential_fit" }).run();
    expect(await mintCard(db, def("intake_classify_waiting"), JOANNA, {})).toMatchObject({ ok: false, message: "Nothing is waiting to be read." });
  });
});

describe("reads charged to the presser (intake_classify, intake_classify_waiting, intake_check_mailbox)", () => {
  it("refuses to read once the presser's week is used up, before anything is read", async () => {
    const { db, id, itemOf } = setup();
    db.insert(S.ai_runs)
      .values({ correlation_id: "spent", task_id: "AI-TASK-001", task_version: "1", kind: "generate", provider: "openai", model_id: "gpt-6-sol", prompt_hash: "h", schema_version: "1", status: "ok", cost_usd: 25, spend_owner: JOANNA.actor_id, via: "ask" })
      .run();
    const before = itemOf();
    expect(await runAction(def("intake_classify"), BUTTON, { intake_event_id: id }, { db })).toMatchObject({ ok: false, code: "over_allowance" });
    expect(await runAction(def("intake_classify_waiting"), BUTTON, {}, { db })).toMatchObject({ ok: false, code: "over_allowance" });
    expect(itemOf()).toEqual(before);
  });
});

describe("a notice from an outside agent's card (intake_create)", () => {
  it("marks the item with the agent's request, as the press of its card runs it", async () => {
    const { db } = setup();
    // The principal `press` builds for an outside agent's card (lib/actions/cards.ts).
    const pressed: Principal = { ...BUTTON, correlation_id: "agent-request-req-9" };
    const r = (await runAction(def("intake_create"), pressed, NOTICE, { db })) as { ok: boolean; intake_event_id: string };
    expect(r).toMatchObject({ ok: true });
    const row = db.select().from(S.intake_events).where(eq(S.intake_events.intake_event_id, r.intake_event_id)).get()!;
    expect(row.raw_message_reference).toBe("agent-request:req-9");
    expect(isAgentReference(row.raw_message_reference)).toBe(true);
    expect(isAskReference(row.raw_message_reference)).toBe(false);
  });
});
