import { describe, expect, it } from "vitest";
import type { CardPersonField } from "@/lib/actions/cards";
import { askedOn } from "./act-card";
import { editsFromForm } from "./card-forms";

const field = (name: string, kind: CardPersonField["kind"], extra: Partial<CardPersonField> = {}): CardPersonField => ({
  name,
  label: name,
  kind,
  required: false,
  reasons: [],
  options: [],
  suggested: null,
  agrees: [],
  when: null,
  ...extra,
});

describe("a page form's submit, as an always-human card's press (2b)", () => {
  const person = [
    field("decision", "choice"),
    field("rationale", "words"),
    field("conditions", "lines"),
    field("evidence_reference_ids", "picks"),
    field("effort_cap_hours", "number"),
    field("checked", "check"),
  ];

  it("sends the person's own fields by their kind and never the record the card holds", () => {
    const fd = new FormData();
    fd.set("decision_package_id", "pkg-1");
    fd.set("rfp_id", "rfp-1");
    fd.set("decision", "pursue");
    fd.set("rationale", "  Strong fit on the incumbent's weak spots. ");
    fd.set("conditions", "Partner for print\n\n Keep the price under 2.1M ");
    fd.append("evidence_reference_ids", "section_3");
    fd.append("evidence_reference_ids", "section_5");
    fd.set("effort_cap_hours", "40");
    fd.set("checked", "on");
    expect(editsFromForm(fd, person)).toEqual({
      decision: "pursue",
      rationale: "Strong fit on the incumbent's weak spots.",
      conditions: ["Partner for print", "Keep the price under 2.1M"],
      evidence_reference_ids: ["section_3", "section_5"],
      effort_cap_hours: 40,
      checked: true,
    });
  });

  it("leaves out a field the person left empty, so the press names the one it needs", () => {
    const fd = new FormData();
    fd.set("decision", "no_pursue");
    fd.set("rationale", "   ");
    fd.set("conditions", "\n");
    fd.set("effort_cap_hours", "a lot");
    expect(editsFromForm(fd, person)).toEqual({ decision: "no_pursue" });
  });
});

describe("which fields the card asks for now", () => {
  const decision = field("decision", "choice", { suggested: "pursue" });
  const owner = field("decision_owner_id", "choice", { when: { field: "decision_source", is: ["executive_override"] } });
  const override = field("override_reason", "words", { when: { field: "decision", differs: true } });
  const person = [decision, owner, override];

  it("asks a field only while the choice it waits on holds one of its values", () => {
    expect(askedOn(owner, {}, person)).toBe(false);
    expect(askedOn(owner, { decision_source: "standard_owner_decision" }, person)).toBe(false);
    expect(askedOn(owner, { decision_source: "executive_override" }, person)).toBe(true);
  });

  it("asks an override reason only when the pick differs from the app's suggestion", () => {
    expect(askedOn(override, {}, person)).toBe(false);
    expect(askedOn(override, { decision: "pursue" }, person)).toBe(false);
    expect(askedOn(override, { decision: "no_pursue" }, person)).toBe(true);
    // A pick the page counts as agreeing (a tier already assigned) isn't asked why.
    expect(askedOn(override, { decision: "no_pursue" }, [{ ...decision, agrees: ["no_pursue"] }, owner, override])).toBe(false);
    // No suggestion: nothing to differ from.
    expect(askedOn(override, { decision: "no_pursue" }, [{ ...decision, suggested: null }, owner, override])).toBe(false);
  });

  it("always asks a field that waits on nothing", () => {
    expect(askedOn(decision, {}, person)).toBe(true);
  });
});

describe("a pick the press needs", () => {
  it("is asked for beside the button in the field's own words", async () => {
    const { choosePrompt } = await import("./act-card");
    expect(choosePrompt("Where the words go")).toBe("Choose where the words go.");
    expect(choosePrompt("Keep this one instead")).toBe("Choose one for “Keep this one instead”.");
  });
});
