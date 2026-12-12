import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { closedOkAllowed, defineAction, runAction, TOKEN_KEYS, type ActionDef } from "./define";
import type { Principal } from "./principal";
import { cardable } from "./cards";
import { definitions } from "./registry";
import { isActionRefusal } from "./refusal";

// One way to run an action. Parse, then who, then the closed check, then the run.

const as = (role: Principal["role"]): Principal => ({ person_id: "p-1", actor_id: "joana.neal", role, via: "button", correlation_id: "c-1" });

function setup(state: "drafting" | "won_closed" = "drafting") {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Define test", issuer_name: "Issuer", lifecycle_state: state }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

const noteDef = defineAction({
  name: "test_note",
  title: "Add a note",
  class: "do",
  who: "writer",
  undo: "none",
  input: z.object({ rfp_id: z.string().min(1), text: z.string().min(1, { error: "Say what the note is." }) }),
  rfp: (i) => i.rfp_id,
  run: (i, { principal }) => ({ ok: true, message: `${principal.actor_id}: ${i.text}` }),
});

describe("runAction", () => {
  it("runs with the parsed input and the principal", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(noteDef, as("writer"), { rfp_id, text: "Call the buyer", extra: 1 }, { db })).toEqual({ ok: true, message: "joana.neal: Call the buyer" });
  });

  it("refuses input that does not parse, naming the field, before anything else", async () => {
    const { db, rfp_id } = setup("won_closed");
    const r = await runAction(noteDef, as("viewer"), { rfp_id, text: "" }, { db });
    expect(r).toMatchObject({ ok: false, code: "invalid_input", message: "Say what the note is." });
    const typed = await runAction(noteDef, as("writer"), { rfp_id: 3, text: "x" }, { db });
    expect(typed).toMatchObject({ code: "invalid_input" });
    expect((typed as { message: string }).message).toMatch(/^rfp_id: /);
  });

  it("refuses a role the definition does not allow", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(noteDef, as("viewer"), { rfp_id, text: "x" }, { db })).toMatchObject({ ok: false, code: "not_allowed" });
    const admin = defineAction({ ...noteDef, name: "test_admin_note", who: "super_admin" });
    expect(await runAction(admin, as("writer"), { rfp_id, text: "x" }, { db })).toMatchObject({ ok: false, code: "not_allowed", message: "That change was not made: it is a super admin's to make. A super admin can make it on its page." });
    expect(await runAction(admin, as("super_admin"), { rfp_id, text: "x" }, { db })).toMatchObject({ ok: true });
  });

  it("refuses a closed RFP before the run", async () => {
    const { db, rfp_id } = setup("won_closed");
    let ran = false;
    const def = defineAction({ ...noteDef, run: () => ((ran = true), { ok: true, message: "ran" }) });
    const r = await runAction(def, as("writer"), { rfp_id, text: "x" }, { db });
    expect(r).toMatchObject({ ok: false, code: "rfp_closed" });
    expect((r as { message: string }).message).toContain("closed (won)");
    expect(ran).toBe(false);
  });

  it("tells the caller when the run happened, so the page can refresh", async () => {
    const { db, rfp_id } = setup();
    const seen: unknown[] = [];
    await runAction(noteDef, as("writer"), { rfp_id, text: "x" }, { db, ran: (i) => seen.push(i) });
    await runAction(noteDef, as("viewer"), { rfp_id, text: "x" }, { db, ran: (i) => seen.push(i) });
    expect(seen).toEqual([{ rfp_id, text: "x" }]);
  });

  it("gives every refusal the one shape", async () => {
    const { db, rfp_id } = setup("won_closed");
    const refusals = [
      await runAction(noteDef, as("writer"), { rfp_id, text: "" }, { db }),
      await runAction(noteDef, as("viewer"), { rfp_id, text: "x" }, { db }),
      await runAction(noteDef, as("writer"), { rfp_id, text: "x" }, { db }),
    ];
    expect(refusals.map((r) => ("code" in r ? r.code : null))).toEqual(["invalid_input", "not_allowed", "rfp_closed"]);
    for (const r of refusals) expect(isActionRefusal(r)).toBe(true);
  });
});

describe("a confirm act's result in Ask (S2e review)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("carries no token path, link or packet when Ask runs it, and all of them at the person's button", async () => {
    for (const [name, value] of [["ASK_ACTS", "on"], ["ASK", "on"], ["CSP", "enforce"]]) vi.stubEnv(name, value);
    const { db, rfp_id } = setup();
    const result = { ok: true, message: "Link made.", path: "/r/tok", links: ["/r/tok"], packets: [{ path: "/r/tok" }] };
    const confirm = defineAction({ ...noteDef, name: "test_share", class: "confirm", run: () => result } as unknown as ActionDef);
    expect(await runAction(confirm, { ...as("writer"), via: "ask" }, { rfp_id, text: "x" }, { db })).toEqual({ ok: true, message: "Link made." });
    expect(await runAction(confirm, as("writer"), { rfp_id, text: "x" }, { db })).toEqual(result);
    // Every caller but the person's button, an outside agent's key included (D-189).
    expect(await runAction(confirm, { ...as("writer"), via: "mcp" }, { rfp_id, text: "x" }, { db })).toEqual({ ok: true, message: "Link made." });
    expect(TOKEN_KEYS).toEqual(["path", "links", "packets"]);
  });
});

describe("closedOk", () => {
  it("is allowed only on reopen, debrief and outcome", () => {
    expect(closedOkAllowed("rfp_reopen")).toBe(true);
    expect(closedOkAllowed("debrief_record")).toBe(true);
    expect(closedOkAllowed("outcome_record")).toBe(true);
    expect(closedOkAllowed("go_no_go_make")).toBe(true);
    expect(closedOkAllowed("plan_add_task")).toBe(false);
    expect(() => defineAction({ ...noteDef, name: "plan_sneak", closedOk: true })).toThrow(/closedOk/);
  });

  it("lets a reopen through on a closed RFP", async () => {
    const { db, rfp_id } = setup("won_closed");
    const reopen = defineAction({ ...noteDef, name: "rfp_reopen", closedOk: true });
    expect(await runAction(reopen, as("writer"), { rfp_id, text: "x" }, { db })).toMatchObject({ ok: true });
  });

  it("no registered definition sets it outside those three", () => {
    expect(definitions().filter((d) => d.closedOk && !closedOkAllowed(d.name)).map((d) => d.name)).toEqual([]);
  });
});

// An act that proposes words is a show act that changes nothing until a person accepts.
describe("proposes", () => {
  const proposing = defineAction({ ...noteDef, name: "test_propose", class: "show", proposes: true, run: () => ({ left: { label: "3.3", why: "It's approved, so it stays as it is." } }) } as unknown as ActionDef);

  it("is only for a show act with no reverse, no lasting consequence and no preview", () => {
    expect(proposing.proposes).toBe(true);
    expect(() => defineAction({ ...noteDef, name: "test_do_propose", proposes: true } as unknown as ActionDef)).toThrow(/cannot set proposes/);
    expect(() => defineAction({ ...noteDef, name: "test_rev_propose", class: "show", undo: "reversed", proposes: true } as unknown as ActionDef)).toThrow(/cannot set proposes/);
    expect(() => defineAction({ ...noteDef, name: "test_last_propose", class: "show", lasting: "It stays.", proposes: true } as unknown as ActionDef)).toThrow(/cannot set proposes/);
    expect(() => defineAction({ ...noteDef, name: "test_prev_propose", class: "show", preview: () => ({ says: "x", versions: {} }), proposes: true } as unknown as ActionDef)).toThrow(/cannot set proposes/);
  });

  it("never goes on a card", () => {
    expect(cardable(proposing)).toBe(false);
    expect(cardable({ class: "show" })).toBe(true);
  });

  it("hands the run the gateway it was given, so an eval run can replay the drafter", async () => {
    const { db, rfp_id } = setup();
    let seen: unknown = "unset";
    const def = defineAction({ ...noteDef, name: "test_gateway", run: (_i, ctx) => ((seen = ctx.gateway), { ok: true, message: "ran" }) });
    await runAction(def, as("writer"), { rfp_id, text: "x" }, { db });
    expect(seen).toBeUndefined();
    const gateway = {} as never;
    await runAction(def, as("writer"), { rfp_id, text: "x" }, { db, gateway });
    expect(seen).toBe(gateway);
  });
});

// Ask's door is open only while Ask may act (ASK_ACTS on top of ASK and CSP=enforce).
describe("Ask's door", () => {
  afterEach(() => vi.unstubAllEnvs());
  const viaAsk: Principal = { ...as("writer"), via: "ask" };
  const acting = (acts: string, ask: string, csp: string) => {
    vi.stubEnv("ASK_ACTS", acts);
    vi.stubEnv("ASK", ask);
    vi.stubEnv("CSP", csp);
  };

  it("is shut unless ASK_ACTS, ASK and CSP=enforce are all on", async () => {
    const { db, rfp_id } = setup();
    for (const [acts, ask, csp] of [["", "on", "enforce"], ["on", "", "enforce"], ["on", "on", "report-only"], ["off", "on", "enforce"]]) {
      acting(acts, ask, csp);
      expect(await runAction(noteDef, viaAsk, { rfp_id, text: "Call the buyer" }, { db })).toEqual({
        ok: false,
        code: "not_allowed",
        error: "That change was not made: Signet does not make changes here. Make it on the page, with its own button.",
        message: "That change was not made: Signet does not make changes here. Make it on the page, with its own button.",
      });
    }
    acting("on", "on", "enforce");
    expect(await runAction(noteDef, viaAsk, { rfp_id, text: "Call the buyer" }, { db })).toEqual({ ok: true, message: "joana.neal: Call the buyer" });
  });

  it("leaves every other door as it was", async () => {
    const { db, rfp_id } = setup();
    acting("", "", "");
    for (const via of ["button", "task", "routine", "mcp"] as const) {
      expect(await runAction(noteDef, { ...as("writer"), via }, { rfp_id, text: "x" }, { db })).toEqual({ ok: true, message: "joana.neal: x" });
    }
  });
});

// The words Ask's tool for an act carries are the definition's own, one plain sentence each.
describe("describe", () => {
  const PERSONA = /\b(I|I'm|I'll|me|my|we|our|us|you|your|AI|Ask|assistant|model|agent|bot)\b/;

  it("is one plain sentence on every act with a door, with no persona and no AI", () => {
    const doors = definitions().filter((d) => d.class !== "line");
    expect(doors.length).toBeGreaterThan(0);
    const bad = doors
      .filter((d) => {
        const w = d.describe ?? "";
        const sentences = w.split(/(?<=[.!?])\s+/).filter(Boolean);
        return sentences.length !== 1 || !/^[A-Z][^]*\.$/.test(w) || w.length > 160 || PERSONA.test(w);
      })
      .map((d) => `${d.name}: ${d.describe ?? "(none)"}`);
    expect(bad).toEqual([]);
  });

  it("catches what it is meant to", () => {
    const one = (w: string) => w.split(/(?<=[.!?])\s+/).filter(Boolean).length === 1 && !PERSONA.test(w);
    expect(one("Sets a plan task's status.")).toBe(true);
    expect(one("I'll set the task's status.")).toBe(false);
    expect(one("Lets the AI set a status.")).toBe(false);
    expect(one("Sets a status. Then saves it.")).toBe(false);
  });
});

// Every act Ask may put on a card has one, and a card for an act Undo can't reverse names what stays.
describe("a card's words", () => {
  it("are drawn for every do and show act that can go on a card", () => {
    const missing = definitions().filter((d) => cardable(d) && !d.preview);
    expect(missing.map((d) => d.name)).toEqual([]);
  });

  it("name what stays, in one plain sentence, on every do act Undo cannot reverse, on a confirm act that says one (S2e-3), and on no other", () => {
    const VOICE = /\b(I|I'm|I'll|me|my|we|our|us|AI|Ask|assistant|agent|bot)\b/;
    const bad = definitions()
      .filter((d) => {
        const owes = d.class === "do" && d.undo === "none";
        if (d.class === "confirm" && d.lasting === undefined) return false;
        if (!owes && d.class !== "confirm") return d.lasting !== undefined;
        const w = d.lasting ?? "";
        return w.split(/(?<=[.!?])\s+/).filter(Boolean).length !== 1 || !/^[A-Z][^]*\.$/.test(w) || w.length > 160 || VOICE.test(w);
      })
      .map((d) => `${d.name}: ${d.lasting ?? "(none)"}`);
    expect(bad).toEqual([]);
  });
});
