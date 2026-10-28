import { describe, expect, it } from "vitest";
import { blocksSubmission } from "./submission";

describe("blocksSubmission", () => {
  it("counts a blocking item nobody has checked yet as blocking, so the count and the rows drawn as blocking agree", () => {
    const items = [
      { key: "a", blocking: true, ok: false },
      { key: "deadline_confirmed", blocking: true, ok: false, unchecked: true },
      { key: "b", blocking: true, ok: true },
      { key: "advisory", blocking: false, ok: false, unchecked: true },
    ];
    expect(items.filter(blocksSubmission).map((i) => i.key)).toEqual(["a", "deadline_confirmed"]);
  });
});
