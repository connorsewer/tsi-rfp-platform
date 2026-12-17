import { describe, expect, it } from "vitest";
import { limitSaid, pressLabel, pressMissing, pressSaid, repeats, rowFor, stoppedSaid, toAdd } from "./upload-rows";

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

  it("adds the same bytes once when two rows hold them", () => {
    const a = { ...rowFor(file("Policy.pdf"), "a"), sha: "s1" };
    const b = { ...rowFor(file("Policy copy.pdf"), "b"), sha: "s1" };
    const c = { ...rowFor(file("Other.pdf"), "c"), sha: "s2" };
    expect([...repeats([a, b, c])]).toEqual([["b", "Policy.pdf"]]);
    expect(toAdd([a, b, c]).map((r) => r.key)).toEqual(["a", "c"]);
    expect(pressLabel([a, b, c])).toBe("Add 2 documents");
    // Taking the first one off makes the second one the file to add.
    expect(toAdd([b, c]).map((r) => r.key)).toEqual(["b", "c"]);
    expect(pressMissing([{ ...a, state: "added" as const }, b])).toBe("Remove the repeated file, or choose another.");
  });

  it("keeps a person's and a newer copy's type, and sums up a press", () => {
    expect(rowFor(file("Jane Doe Bio.pdf"), "a", { person: "Jane Doe" })).toMatchObject({ doc_type: "bio", person: "Jane Doe" });
    expect(rowFor(file("anything.pdf"), "a", { replaces: { doc_type: "w9", entity: "TSI Canada" } })).toMatchObject({ doc_type: "w9", entity: "TSI Canada" });
    expect(pressSaid(10, 2, 1)).toBe("Added 10 documents. 2 were already in the library. 1 could not be added.");
    expect(pressSaid(1, 0)).toBe("Added 1 document.");
    expect(pressSaid(11, 0, 1, 3)).toBe("Added 11 documents (3 to People). 1 could not be added.");
    expect(pressSaid(2, 0, 0, 2)).toBe("Added 2 documents.");
    expect(stoppedSaid(4, 13)).toBe("Added 4 of 13 documents. The rest were not added.");
    expect(limitSaid(20, 5)).toBe("20 files added to the list. 5 more were not. Add them in another press.");
    expect(pressSaid(0, 2)).toBe("2 were already in the library.");
  });
});
