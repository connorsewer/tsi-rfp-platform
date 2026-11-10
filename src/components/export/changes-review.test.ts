import { describe, expect, it } from "vitest";
import { redoSaid } from "./changes-review";

// D-422: what the Redo box says after a press, from the act's three shapes of result.
describe("redoSaid", () => {
  it("says a new rewrite waits, passes on why nothing was proposed, and names a refusal", () => {
    expect(redoSaid({ proposed: { change_id: "c", label: "3.2" } })).toEqual({ ok: true, message: "Redone on the latest words. Read the new rewrite, then accept or reject it." });
    expect(redoSaid({ left: { label: "3.2", why: "It is final, so it stays as it is." } })).toEqual({ ok: false, message: "It is final, so it stays as it is." });
    expect(redoSaid({ ok: false, message: "That rewrite is not waiting on this RFP." })).toEqual({ ok: false, message: "That rewrite is not waiting on this RFP." });
    expect(redoSaid(undefined)).toEqual({ ok: false, message: "Nothing was redone. Try again in a minute." });
  });
});
