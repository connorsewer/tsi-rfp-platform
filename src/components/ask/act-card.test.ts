import { describe, expect, it } from "vitest";
import type { CardView } from "@/lib/actions/cards";
import { errorUnderFields } from "./act-card";

// D-435: a refused press shows its words under the person's fields or under the button, never both and never neither.
// The card renders the fields line only inside its "not stopped, not held, no page form" branch, so the line under the
// fields shows exactly when errorUnderFields is true there, and the bottom line exactly when it is false.
describe("where a refused press on an always-human card shows its words (D-435)", () => {
  const field = { name: "lob" } as unknown as NonNullable<CardView["person"]>[number];
  const form = { kind: "x", props: {}, rfp_id: null, actor_id: "a" } as unknown as CardView["form"];
  const cases: Array<{ name: string; card: Pick<CardView, "form" | "person">; stale: string | null; held: string | null; under: boolean }> = [
    { name: "person fields, waiting", card: { person: [field], form: null }, stale: null, held: null, under: true },
    { name: "no person fields", card: { person: null, form: null }, stale: null, held: null, under: false },
    { name: "empty person fields", card: { person: [], form: null }, stale: null, held: null, under: false },
    { name: "a page form", card: { person: [field], form }, stale: null, held: null, under: false },
    { name: "stale", card: { person: [field], form: null }, stale: "The page changed.", held: null, under: false },
    { name: "held", card: { person: [field], form: null }, stale: null, held: "Signet stopped this card.", under: false },
  ];

  for (const c of cases) {
    it(`${c.name}: the words show in exactly one place`, () => {
      // The line under the fields renders only in the branch with no stale, no held and no page form.
      const fieldsBranch = !c.stale && !c.held && !c.card.form;
      const underFields = fieldsBranch && errorUnderFields(c.card, c.stale, c.held);
      const bottom = !errorUnderFields(c.card, c.stale, c.held);
      expect(underFields).toBe(c.under);
      expect(Number(underFields) + Number(bottom)).toBe(1);
    });
  }
});
