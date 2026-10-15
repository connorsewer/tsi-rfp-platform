import { describe, expect, it } from "vitest";
import { flagSentence } from "./before-approve";

describe("flagSentence", () => {
  it("says a held-back claim the way the reviewer packet does, without rule ids", () => {
    expect(flagSentence({ kind: "d3_certification", verdict: "blocked", detail: '"HITRUST certified" may not be asserted (D3, Budish (Compliance)). TSI doesn\'t hold HITRUST. Leave it out.' })).toBe(
      '"HITRUST certified" can’t go in an answer. TSI doesn\'t hold HITRUST. Leave it out.',
    );
    expect(
      flagSentence({ kind: "number_check", verdict: "red", detail: '"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.' }),
    ).toBe('The answer says "4,900 employees". Company headcount in the facts registry is 10,000+ (a newer figure, waiting for sign-off). It replaces the older 4,900.');
  });
});
