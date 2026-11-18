import { clearFixturePeople } from "@/test/people";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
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

// Intake's acts, as Ask and a button run them.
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
    // A card Ask made is Ask's whatever surface presses it, so what its press writes reads via Ask.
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
      expect(await runAction(def("intake_review"), BUTTON, { intake_event_id: id, review_outcome: "routed", reason: "", routed_to }, { db })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("is not on People") });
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
    expect(await runAction(def("intake_review"), BUTTON, { intake_event_id: id, review_outcome: "passed_before_zoho", reason: "" }, { db })).toMatchObject({ ok: false, message: "Closing an intake event needs a reason. Say why it is not a fit." });
    expect(await runAction(def("intake_review"), BUTTON, { intake_event_id: id, review_outcome: "added_to_rfp", reason: "" }, { db })).toMatchObject({ ok: false, message: expect.stringContaining("has its own fields") });
  });
});

describe("an intake outcome on Ask's always-human card (WO-ask step 3, 2b)", () => {
  /** Joanna at her own card: the press route gives each press its own correlation id. */
  const maker: Principal = { ...JOANNA, via: "button", correlation_id: "press-1" };
  const review = def("intake_review");
  const minted = async (s: ReturnType<typeof setup>) => {
    const r = await mintCard(s.db, review, JOANNA, { intake_event_id: s.id });
    if (!r.ok) throw new Error(r.message);
    return r.card_id;
  };
  /** What the act wrote as Joanna, past the card's own events. */
  const byJoanna = (s: ReturnType<typeof setup>) =>
    s.db
      .select()
      .from(S.workflow_events)
      .where(eq(S.workflow_events.actor_id, "joanna.neal"))
      .all()
      .filter((e) => !e.event_type.startsWith("proposed_change."));

  it("is drawn from the item alone, offering the outcomes and people the outcome form offers, the classifier's read only suggested", async () => {
    const s = setup();
    clearFixturePeople(s.db);
    const ctx = { db: s.db, principal: JOANNA };
    const drawn = await review.preview!({ intake_event_id: s.id }, ctx);
    expect(drawn).toMatchObject({ says: 'Record an outcome for "RFP: claims services for Acme Health" under your name', from: "intake_email" });
    expect(Object.keys("versions" in drawn ? drawn.versions : {}).sort()).toEqual([`intake_events:${s.id}`, `intake_offers:${s.id}`]);
    const offers = "offers" in drawn ? drawn.offers : undefined;
    expect(offers?.review_outcome).toEqual({
      options: [
        { value: "routed", label: "Route to an owner" },
        { value: "parked", label: "Keep for later" },
        { value: "deleted_untracked", label: "Close, not tracked", hint: "Not an opportunity: junk, or no fit for TSI." },
        { value: "passed_before_zoho", label: "Close, declined before it reached the CRM", hint: "A real bid TSI chose not to pursue, closed before it reached the CRM." },
      ],
      suggested: null,
    });
    expect(offers?.routed_to?.options?.map((o) => [o.value, o.label])).toEqual([
      ["p-joanna", "Joanna Neal"],
      ["p-neil", "Neil Brooks"],
    ]);
    s.db.update(S.intake_events).set({ classification: "potential_fit", recommended_action: "park" }).run();
    expect(await review.preview!({ intake_event_id: s.id }, ctx)).toMatchObject({ offers: { review_outcome: { suggested: "parked" } } });
    // Converting is its own act: the card suggests nothing it doesn't offer.
    s.db.update(S.intake_events).set({ recommended_action: "create_rfp_record" }).run();
    expect(await review.preview!({ intake_event_id: s.id }, ctx)).toMatchObject({ offers: { review_outcome: { suggested: null } } });
    s.db.update(S.intake_events).set({ review_outcome: "parked" }).run();
    expect(await review.preview!({ intake_event_id: s.id }, ctx)).toMatchObject({ says: 'Change the outcome of "RFP: claims services for Acme Health" under your name' });
  });

  it("refuses an item that is gone, closed or already on an RFP", async () => {
    const s = setup();
    const ctx = { db: s.db, principal: JOANNA };
    expect(await review.preview!({ intake_event_id: "ie-gone" }, ctx)).toMatchObject({ ok: false, message: expect.stringContaining("cannot be found") });
    s.db.update(S.intake_events).set({ review_outcome: "passed_before_zoho" }).run();
    expect(await review.preview!({ intake_event_id: s.id }, ctx)).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("is made with the person's fields empty, and refuses an outcome, a person or a reason Ask names", async () => {
    const s = setup();
    for (const held of [{ review_outcome: "parked" }, { routed_to: "p-neil" }, { reason: "Not a fit." }]) {
      expect(await mintCard(s.db, review, JOANNA, { intake_event_id: s.id, ...held })).toMatchObject({ ok: false, message: expect.stringMatching(/is the person's to fill on the card/) });
    }
    const id = await minted(s);
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()?.action_input).toEqual({ intake_event_id: s.id });
    const view = (await cardViews(s.db, JOANNA, [JOANNA.correlation_id]))[id];
    expect(view.person?.map((f) => [f.name, f.label, f.kind, f.required, f.when ?? null])).toEqual([
      ["review_outcome", "Outcome", "choice", true, null],
      ["routed_to", "Who it goes to", "choice", true, { field: "review_outcome", is: ["routed"] }],
      ["reason", "Reason", "words", false, null],
    ]);
  });

  it("records the person's outcome as theirs via Ask, refusing a press with nothing picked, an outcome or a person not offered, or a close with no reason", async () => {
    const s = setup();
    const id = await minted(s);
    const pressing = (edits: Record<string, unknown>) => press(s.db, maker, { card_id: id, decision: "accepted", edits });
    expect(await pressing({ reason: "x" })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Outcome". Choose one and press again.' });
    expect(await pressing({ review_outcome: "converted_to_rfp_opportunity" })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(await pressing({ review_outcome: "routed" })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Who it goes to". Choose one and press again.' });
    expect(await pressing({ review_outcome: "routed", routed_to: "p-nobody" })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    // The reason a close needs is the run's to ask for, in its own words.
    expect(await pressing({ review_outcome: "passed_before_zoho" })).toMatchObject({ ok: false, message: expect.stringContaining("Closing an intake event needs a reason. Say why it is not a fit.") });
    expect(s.itemOf()?.review_outcome).toBeNull();
    expect(await pressing({ review_outcome: "passed_before_zoho", reason: "Outside our lines." })).toMatchObject({ ok: true });
    expect(s.itemOf()).toMatchObject({ review_outcome: "passed_before_zoho", reviewed_by: "joanna.neal" });
    expect(byJoanna(s).length).toBeGreaterThan(0);
    for (const e of byJoanna(s)) expect(e.metadata, e.event_type).toMatchObject({ via: "ask", turn_id: JOANNA.correlation_id, rationale_from: "typed" });
  });

  it("asks who it goes to only once the person picks routing, and sends no person for any other outcome", async () => {
    const s = setup();
    const id = await minted(s);
    const ran: Record<string, unknown>[] = [];
    const watching = (name: string) => (name === "intake_review" ? { ...review, run: (i: Record<string, unknown>, ctx: Parameters<ActionDef["run"]>[1]) => (ran.push(i), review.run(i, ctx)) } : def(name as keyof typeof REGISTRY));
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { review_outcome: "parked", routed_to: "p-neil" } }, watching)).toMatchObject({ ok: true });
    expect(ran).toEqual([expect.not.objectContaining({ routed_to: "p-neil" })]);
    expect(s.itemOf()?.review_outcome).toBe("parked");
    for (const e of byJoanna(s)) expect(e.metadata, e.event_type).not.toHaveProperty("routed_to");
  });

  it("hands the route link a press makes to the card's maker alone, never to the card or an event", async () => {
    const s = setup();
    const id = await minted(s);
    const r = await press(s.db, maker, { card_id: id, decision: "accepted", edits: { review_outcome: "routed", routed_to: "p-neil", reason: "Claims is Neil's." } });
    expect(r).toMatchObject({ ok: true, link: { path: expect.stringMatching(/^\/r\//) } });
    const path = r.ok && r.link ? r.link.path : "";
    expect(r.ok && r.result).not.toHaveProperty("path");
    expect(s.itemOf()?.review_outcome).toBe("routed");
    expect(byJoanna(s).map((e) => e.metadata)).toContainEqual(expect.objectContaining({ routed_to: "p-neil", via: "ask" }));
    expect(JSON.stringify(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get())).not.toContain(path);
    expect(JSON.stringify(s.db.select().from(S.workflow_events).all())).not.toContain(path);
  });
});

describe("the other intake cards", () => {
  it("refuses a card for an item that is gone or already on an RFP", async () => {
    const { db, id } = setup();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Acme Health RFP", issuer_name: "Acme Health", lifecycle_state: "drafting" }).returning().get();
    expect(await mintCard(db, def("intake_classify"), JOANNA, { intake_event_id: "ie-gone" })).toMatchObject({ ok: false, message: expect.stringContaining("cannot be found") });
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
    // A writer's allowance is a week's $20; with no account a person reads as the demo super admin (a day's $50).
    const joanna = db.insert(S.people).values({ name: "Joanna Neal" }).returning().get();
    db.insert(S.accounts).values({ person_id: joanna.person_id, actor_id: JOANNA.actor_id, role: "writer" }).run();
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
