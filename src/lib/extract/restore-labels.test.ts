import { describe, expect, it } from "vitest";
import { restoreLabels } from "./requirements-view";

describe("restoreLabels (design audit: 1.1 between 1.09 and 1.11)", () => {
  it("gives a one-digit label its zero back where the section numbers with two digits", () => {
    const m = restoreLabels(["1.09", "1.1", "1.11", "4.2", "4.21", "3.19.1"]);
    expect(m.get("1.1")).toBe("1.10");
    expect(m.get("4.2")).toBe("4.20");
    expect(m.get("3.19.1")).toBe("3.19.1");
  });

  it("leaves one-digit sections alone", () => {
    const m = restoreLabels(["2.1", "2.2", "2.3", "Q4", ""]);
    expect([...m.values()]).toEqual(["2.1", "2.2", "2.3", "Q4", ""]);
  });

  it("sorts naturally once restored", () => {
    const labels = [...restoreLabels(["1.1", "1.09", "1.11", "2.01", "1.01"]).values()];
    labels.sort(new Intl.Collator("en", { numeric: true }).compare);
    expect(labels).toEqual(["1.01", "1.09", "1.10", "1.11", "2.01"]);
  });
});
