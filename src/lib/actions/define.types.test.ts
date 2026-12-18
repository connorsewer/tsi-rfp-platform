import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ActionDef } from "./define";

// D-617: tsc checks these; each bad case is a good one plus the one field its class may not carry.
const input = z.object({ rfp_id: z.string() });
type Def = ActionDef<typeof input, { ok: boolean }>;
const base = { name: "t", title: "T", who: "writer", input, run: () => ({ ok: true }) } as const;

export const good: Def[] = [
  { ...base, class: "do", undo: "none", lasting: "It stays.", back: { act: "t_back" } },
  { ...base, class: "do", undo: "reversed" },
  { ...base, class: "confirm", undo: "none", person: [{ name: "rfp_id", label: "RFP", kind: "line" }] },
  { ...base, class: "show", undo: "none", proposes: true },
  { ...base, class: "show", undo: "reversed", preview: () => ({ says: "x", versions: {} }) },
  { ...base, class: "line", undo: "none", toastOnly: true },
];

export const bad: Def[] = [
  // @ts-expect-error A do act has no person fields.
  { ...base, class: "do", undo: "none", person: [{ name: "rfp_id", label: "RFP", kind: "line" }] },
  // @ts-expect-error A proposing show act has no preview.
  { ...base, class: "show", undo: "none", proposes: true, preview: () => ({ says: "x", versions: {} }) },
  // @ts-expect-error A proposing show act has no reverse.
  { ...base, class: "show", undo: "reversed", proposes: true },
  // @ts-expect-error A line act has no way back.
  { ...base, class: "line", undo: "none", back: { act: "t_back" } },
  // @ts-expect-error An act Undo reverses has no way back.
  { ...base, class: "do", undo: "reversed", back: { act: "t_back" } },
  // @ts-expect-error An act Undo reverses has no lasting consequence.
  { ...base, class: "confirm", undo: "reversed", lasting: "It stays." },
  // @ts-expect-error Only a line act is toast only.
  { ...base, class: "do", undo: "none", toastOnly: true },
];

describe("act shapes (D-617)", () => {
  it("compile only as their class allows (tsc checks the cases above)", () => {
    expect(good).toHaveLength(6);
    expect(bad).toHaveLength(7);
  });
});
