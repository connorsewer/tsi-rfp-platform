import { describe, expect, it } from "vitest";
import { attachedLine, carriesFiles, filesToSend, pickProblem, shownFiles, takeFiles, uploading, type ComposerFile } from "./attach";

// D-218: what the composer does with files picked or dropped, before and after each goes up.

const MB = 1024 * 1024;
let n = 0;
const key = () => `k${++n}`;
const pick = (name: string, size: number) => ({ name, size });

describe("files picked in the composer", () => {
  it("go up one chip each, up to five on a message, and a line says how many did not fit", () => {
    const first = takeFiles([], [pick("a.pdf", 10), pick("b.pdf", 20)], key);
    expect(first.add.map((f) => [f.name, f.state])).toEqual([
      ["a.pdf", "uploading"],
      ["b.pdf", "uploading"],
    ]);
    expect(first.note).toBeNull();
    const more = takeFiles(first.add, [pick("c.pdf", 1), pick("d.pdf", 1), pick("e.pdf", 1), pick("f.pdf", 1), pick("g.pdf", 1)], key);
    expect(more.add.map((f) => f.name)).toEqual(["c.pdf", "d.pdf", "e.pdf"]);
    expect(more.note).toBe("A message carries up to 5 files, so 2 were not added. Send these, then attach the rest.");
    expect(takeFiles([...first.add, ...more.add], [pick("h.pdf", 1)], key).note).toBe("A message carries up to 5 files, so 1 was not added. Send these, then attach the rest.");
  });

  it("are refused on the chip, without going up, when empty or past the largest any page takes; a refused chip takes no room", () => {
    const taken = takeFiles([], [pick("empty.pdf", 0), pick("huge.pdf", 60 * MB)], key);
    expect(taken.add).toMatchObject([
      { name: "empty.pdf", state: "not_added", message: "That file is empty." },
      { name: "huge.pdf", state: "not_added", message: "That file is 60.0 MB. Ask takes files up to 50 MB." },
    ]);
    expect(pickProblem({ size: 50 * MB })).toBeNull();
    expect(takeFiles(taken.add, Array.from({ length: 5 }, (_, i) => pick(`${i}.pdf`, 1)), key).add).toHaveLength(5);
  });

  it("send only the stored ones, by id, and show them by name, type and size", () => {
    const files: ComposerFile[] = [
      { key: "1", name: "Addendum 2.pdf", size_bytes: 88_412, state: "ready", file_id: "f1", type: "PDF" },
      { key: "2", name: "big.pdf", size_bytes: 1, state: "not_added", message: "No." },
      { key: "3", name: "slow.docx", size_bytes: 5, state: "uploading" },
    ];
    expect(uploading(files)).toBe(true);
    expect(filesToSend(files)).toEqual(["f1"]);
    expect(shownFiles(files)).toEqual([{ name: "Addendum 2.pdf", type: "PDF", size_bytes: 88_412 }]);
    expect(attachedLine([...shownFiles(files), { name: "Q&A.pdf", type: "PDF", size_bytes: 2 * MB }])).toBe("Attached: Addendum 2.pdf (PDF, 86 KB), Q&A.pdf (PDF, 2.0 MB)");
  });

  it("are taken from a drag only when it carries files", () => {
    expect(carriesFiles(["Files", "application/x-moz-file"])).toBe(true);
    expect(carriesFiles(["text/plain", "text/uri-list"])).toBe(false);
    expect(carriesFiles(undefined)).toBe(false);
  });
});
