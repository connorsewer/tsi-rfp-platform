import { describe, expect, it } from "vitest";
import { restoreLabels } from "./requirements-view";
import { restoreByFile } from "@/lib/rfp/source-label";

describe("restoreLabels (1.1 between 1.09 and 1.11)", () => {
  it("gives a one-digit label its zero back where the section numbers with a leading zero", () => {
    const m = restoreLabels(["1.09", "1.1", "1.11", "4.02", "4.2", "4.21", "3.19.1"]);
    expect(m.get("1.1")).toBe("1.10");
    expect(m.get("4.2")).toBe("4.20");
    expect(m.get("3.19.1")).toBe("3.19.1");
  });

  it("keeps an outline's 2.1 and 2.2 when the section runs on to 2.10, 2.11 and 2.12", () => {
    const labels = ["2", "2.1", "2.2", "2.2.1", "2.3", "2.10", "2.11", "2.12", "2.12.1"];
    const m = restoreLabels(labels);
    expect(labels.map((l) => m.get(l))).toEqual(labels);
  });

  it("never turns 1.1 into 1.10 when 1.10 is its own item, even with a leading zero", () => {
    const m = restoreLabels(["1.01", "1.1", "1.10", "1.11"]);
    expect(m.get("1.1")).toBe("1.1");
    expect(m.get("1.10")).toBe("1.10");
  });

  it("keeps 1.0 as it is in a section that numbers with a leading zero", () => {
    expect(restoreLabels(["1.0", "1.01", "1.02"]).get("1.0")).toBe("1.0");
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

describe("restoreByFile (D-587: the zero goes back only within the file that numbers with one)", () => {
  it("leaves a Word heading 3.2 as it is when the spreadsheet in the same RFP numbers 3.01 to 3.07", () => {
    const m = restoreByFile([
      ...["3.0", "3.01", "3.02", "3.03", "3.07", "1.01", "1.08"].map((label) => ({ label, file: "sheet" })),
      ...["3", "3.1", "3.2", "3.2.1", "1", "1.1", "2.1", "2.2"].map((label) => ({ label, file: "word" })),
    ]);
    expect(["3.1", "3.2", "1.1", "2.2"].map((l) => m.get(l))).toEqual(["3.1", "3.2", "1.1", "2.2"]);
  });

  it("still gives the zero back inside the spreadsheet that numbers with it", () => {
    const m = restoreByFile(["1.01", "1.09", "1.1", "1.11"].map((label) => ({ label, file: "sheet" })));
    expect(m.get("1.1")).toBe("1.10");
  });

  it("keeps a label as written when one file would restore it and another would not", () => {
    const m = restoreByFile([
      ...["4.01", "4.09", "4.1", "4.11"].map((label) => ({ label, file: "sheet" })),
      ...["4", "4.1", "4.2"].map((label) => ({ label, file: "word" })),
    ]);
    expect(m.get("4.1")).toBe("4.1");
  });

  it("reads rows with no file (a person added them) as one group of their own", () => {
    const m = restoreByFile([...["2.01", "2.02"].map((label) => ({ label, file: "sheet" })), { label: "2.1", file: null }]);
    expect(m.get("2.1")).toBe("2.1");
  });
});
