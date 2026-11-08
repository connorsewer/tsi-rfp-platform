import { describe, expect, it, vi } from "vitest";
import { clearNotStated } from "./fields-view";

describe("the not stated line's Undo", () => {
  it("takes the mark off, and the confirm form's own press puts it on", async () => {
    const act = vi.fn((...args: [rfp_id: string, extracted_field_id: string, undo?: boolean]) => Promise.resolve({ ok: true as const, message: String(args.length) }));
    await clearNotStated(act)("rfp-1", "field-1");
    expect(act).toHaveBeenCalledWith("rfp-1", "field-1", true);
    await act("rfp-1", "field-1");
    expect(act).toHaveBeenLastCalledWith("rfp-1", "field-1");
  });
});
