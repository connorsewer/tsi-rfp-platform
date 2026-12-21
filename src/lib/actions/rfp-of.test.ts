import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { startPractice } from "@/lib/tour/practice";
import { checkAction, defineAction, type ActionDef } from "./define";
import type { Principal } from "./principal";
import { closedRefusal, refusal } from "./refusals";
import { definitions } from "./registry";

// D-181 and D-132: the closed check and the practice check run on the RFP an act names. An act whose input has an
// `rfp_id` names that RFP without writing a hook; a hook is written only when the RFP comes from another field.

const shapeOf = (def: ActionDef) => (def.input instanceof z.ZodObject ? (def.input.shape as Record<string, z.ZodType>) : {});
const withRfpId = () => definitions().filter((d) => Object.hasOwn(shapeOf(d), "rfp_id"));
const admin: Principal = { person_id: "p-sam.admin", actor_id: "sam.admin", role: "super_admin", via: "button", correlation_id: "c" };

describe("the RFP an act names", () => {
  it("is its input's rfp_id for every act that has one, and a hook of its own names it for the rest", () => {
    expect(withRfpId().length).toBeGreaterThan(190);
    expect(withRfpId().filter((d) => d.rfp?.({ rfp_id: "rfp-1" } as never) !== "rfp-1").map((d) => d.name)).toEqual([]);
    expect(definitions().filter((d) => d.rfp && !Object.hasOwn(shapeOf(d), "rfp_id")).map((d) => d.name)).toEqual(["fact_value_remove"]);
  });

  it("is read from inputs that are all plain objects", () => {
    // A transformed or piped input hides its rfp_id from defineAction and from this test alike.
    expect(definitions().filter((d) => !(d.input instanceof z.ZodObject)).map((d) => d.name)).toEqual([]);
  });

  it("is nothing, and refuses nothing, when an optional rfp_id is left out", () => {
    // No act's rfp_id is optional today; a later one must not be refused for leaving it out.
    expect(withRfpId().filter((d) => shapeOf(d).rfp_id.safeParse(undefined).success).map((d) => d.name)).toEqual([]);
    const def = defineAction({ name: "test_rfp_optional", title: "Note", class: "do", who: "writer", undo: "none", input: z.object({ rfp_id: z.string().nullish() }), run: () => ({ ok: true }) });
    expect(def.rfp?.({})).toBeUndefined();
    expect(checkAction(def, admin, {}, openDb(":memory:"))).toMatchObject({ ok: true });
  });

  describe("is the RFP the closed and practice checks read, for every act", () => {
    const db = openDb(":memory:");
    const closed = db.insert(rfp_opportunities).values({ rfp_name: "Closed", issuer_name: "Issuer", lifecycle_state: "won_closed" }).returning().get().rfp_id;
    const practice = startPractice(db, "wendy.one", new Date("2026-10-09T15:00:00Z"));
    // The act's own schema is left out on purpose: the RFP checks run before anything else of the act's is read, so an input
    // holding only the RFP reaches them, and each refusal is asserted exactly, so a parse refusal can't pass for one.
    const onlyRfp = z.object({ rfp_id: z.string() });

    it("refuses a closed RFP unless the act works on one", () => {
      const wrong = withRfpId()
        .map((d) => ({ d, r: checkAction(d, admin, { rfp_id: closed }, db, onlyRfp) }))
        .filter(({ d, r }) => JSON.stringify(r) !== JSON.stringify(d.closedOk ? { ok: true, input: { rfp_id: closed } } : closedRefusal("won_closed")))
        .map(({ d }) => d.name);
      expect(wrong).toEqual([]);
    });

    it("refuses another person's practice RFP as an RFP that is not there", () => {
      const wrong = withRfpId()
        .filter((d) => JSON.stringify(checkAction(d, admin, { rfp_id: practice }, db, onlyRfp)) !== JSON.stringify(refusal("act_rfp_missing")))
        .map((d) => d.name);
      expect(wrong).toEqual([]);
    });
  });
});
