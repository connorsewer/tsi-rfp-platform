import { describe, expect, it } from "vitest";
import { pressLabel, pressMissing, pressSaid, rowFor, toAdd } from "./upload-rows";

/** D-639. The rows of Add a document, filled from each file's name and checked before one press adds them all. */

const file = (name: string, size = 2048) => ({ name, size });

describe("Add a document rows", () => {
  it("fills each row from the team's file names, and a refused file is only removed", () => {
    const rows = [rowFor(file("Resume - BPO - Jane Doe.docx"), "a"), rowFor(file("SOC 2 Type II 2026.pdf"), "b"), rowFor(file("setup.exe"), "c")];
    expect(rows[0]).toMatchObject({ doc_type: "resume", person: "Jane Doe", title: "Resume - BPO - Jane Doe", state: "ready", refused: false });
    expect(rows[1]).toMatchObject({ doc_type: "soc_report", state: "ready" });
    expect(rows[2]).toMatchObject({ state: "failed", refused: true, said: expect.stringContaining("cannot go in the library") });
    expect(toAdd(rows).map((r) => r.key)).toEqual(["a", "b"]);
    expect(pressLabel(rows)).toBe("Add 2 documents");
    expect(pressMissing(rows)).toBeNull();
  });

  it("says what is missing before the press, for one file or several", () => {
    const resume = { ...rowFor(file("scan001.pdf"), "a"), doc_type: "resume" as const, person: "" };
    expect(pressMissing([])).toBe("Choose a file first.");
    expect(pressMissing([resume])).toBe("Say whose it is.");
    expect(pressMissing([resume, { ...rowFor(file("b.pdf"), "b"), title: " " }])).toBe("Give each file a name.");
    expect(pressMissing([rowFor(file("setup.exe"), "c")])).toBe("Remove the files the library cannot take, or choose others.");
    expect(pressLabel([resume])).toBe("Add to library");
  });

  it("keeps a person's and a newer copy's type, and sums up a press", () => {
    expect(rowFor(file("Jane Doe Bio.pdf"), "a", { person: "Jane Doe" })).toMatchObject({ doc_type: "bio", person: "Jane Doe" });
    expect(rowFor(file("anything.pdf"), "a", { replaces: { doc_type: "w9", entity: "TSI Canada" } })).toMatchObject({ doc_type: "w9", entity: "TSI Canada" });
    expect(pressSaid(3, 1)).toBe("Added 3 documents to the library as unreviewed. 1 was already in the library.");
    expect(pressSaid(0, 2)).toBe("2 were already in the library.");
  });
});
