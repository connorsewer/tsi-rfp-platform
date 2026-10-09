import { afterEach, describe, expect, it, vi } from "vitest";
import { OPEN_ASK, openAsk, type AskOpening } from "./open-ask";

afterEach(() => vi.unstubAllGlobals());

describe("openAsk", () => {
  it("hands the opening to whatever listens, and does nothing while nothing does", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    expect(() => openAsk({ view: "/rfps/r1/drafting" })).not.toThrow();

    const got: AskOpening[] = [];
    target.addEventListener(OPEN_ASK, (e) => got.push((e as CustomEvent<AskOpening>).detail));
    openAsk({ view: "/rfps/r1/drafting/document", selection: "Every call is recorded.", question_ids: ["q1"], prompt: "Tighten this", size: "full" });
    expect(got).toEqual([{ view: "/rfps/r1/drafting/document", selection: "Every call is recorded.", question_ids: ["q1"], prompt: "Tighten this", size: "full" }]);
  });
});
