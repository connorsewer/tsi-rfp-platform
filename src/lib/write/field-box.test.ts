import { describe, expect, it, vi } from "vitest";
import { changedSince, FieldBox, type SaveField } from "./field-box";

/** A page that saves: each call is recorded, and answers with the version written, or null when the save did not land. */
function page(answers: Array<number | null | Error> = []) {
  let version = 1;
  const calls: Array<{ value: string; before: string; undo: boolean }> = [];
  const save = vi.fn<SaveField>(async (value, before, o) => {
    calls.push({ value, before, undo: o.undo });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    if (next === null) return null;
    version = next ?? version + 1;
    return version;
  });
  return { save, calls, version: () => version };
}

describe("a field box under the answer on Draft (D-563)", () => {
  it("saves nothing when the person tabs through without changing the words", async () => {
    const p = page();
    const box = new FieldBox("18% of what we collect", p.save);
    await box.leave();
    box.type("18% of what we collect  ");
    await box.leave();
    expect(p.save).not.toHaveBeenCalled();
    expect(box.state.status).toBe("idle");
  });

  it("saves a changed value once, says Saving until the page shows the version it wrote, then goes quiet", async () => {
    const p = page();
    const box = new FieldBox("", p.save);
    box.arrived("", 1);
    box.type(" Birch Water District ");
    const leaving = box.leave();
    expect(box.state.status).toBe("saving");
    await leaving;
    // Leaving again with the same words saves nothing more.
    await box.leave();
    expect(p.calls).toEqual([{ value: "Birch Water District", before: "", undo: false }]);
    expect(box.state.status).toBe("saving");
    box.arrived("Birch Water District", 2);
    expect(box.state).toEqual({ text: " Birch Water District ", saved: "Birch Water District", status: "idle" });
  });

  it("keeps the words in the box when a save fails, says Not saved, and Try again saves them", async () => {
    const p = page([null, new Error("offline"), 2]);
    const box = new FieldBox("", p.save);
    box.type("Cobalt Credit Union");
    await box.leave();
    expect(box.state).toEqual({ text: "Cobalt Credit Union", saved: "", status: "failed" });
    // Leaving again also tries again, and a thrown save is a failed save too.
    await box.leave();
    expect(box.state.status).toBe("failed");
    await box.retry();
    expect(p.calls.map((c) => c.value)).toEqual(["Cobalt Credit Union", "Cobalt Credit Union", "Cobalt Credit Union"]);
    expect(box.state).toMatchObject({ text: "Cobalt Credit Union", saved: "Cobalt Credit Union", status: "saving" });
    box.arrived("Cobalt Credit Union", 2);
    expect(box.state.status).toBe("idle");
  });

  it("Escape puts back the last saved words, and leaving then saves nothing", async () => {
    const p = page();
    const box = new FieldBox("Net 30", p.save);
    box.type("Net 45, and a 2% discount");
    expect(box.key({ key: "Escape" })).toBe(true);
    expect(box.state.text).toBe("Net 30");
    await box.leave();
    expect(p.save).not.toHaveBeenCalled();
    // With nothing to put back, Escape is left to the page.
    expect(box.key({ key: "Escape" })).toBe(false);
  });

  it("Enter saves a one-line value; Shift+Enter, a value of several lines and a key while composing are left as typing", async () => {
    const p = page();
    const box = new FieldBox("", p.save);
    box.type("Avery Freight Lines");
    expect(box.key({ key: "Enter", isComposing: true })).toBe(false);
    expect(box.key({ key: "Enter", shiftKey: true })).toBe(false);
    expect(box.key({ key: "Enter" })).toBe(true);
    await vi.waitFor(() => expect(p.calls.map((c) => c.value)).toEqual(["Avery Freight Lines"]));
    box.type("Avery Freight Lines\nChicago");
    expect(box.key({ key: "Enter" })).toBe(false);
    expect(p.calls).toHaveLength(1);
  });

  it("Undo puts the words from before back in the box and saves them, unless the box changed since", async () => {
    const p = page();
    const box = new FieldBox("Net 30", p.save);
    box.type("Net 45");
    await box.leave();
    box.arrived("Net 45", 2);
    expect(box.undo("Net 45", "Net 30")).toEqual({ ok: true });
    expect(box.state.text).toBe("Net 30");
    await vi.waitFor(() => expect(p.calls.at(-1)).toEqual({ value: "Net 30", before: "Net 45", undo: true }));
    // A save that the box has moved past is not taken back: the person typed since.
    box.type("Net 60");
    expect(box.undo("Net 30", "Net 45")).toEqual({ ok: false, by: "you" });
    expect(box.state.text).toBe("Net 60");
  });

  it("an Undo refused says in one line who changed the field since, by the buyer's header, and that it stays", async () => {
    const p = page();
    const box = new FieldBox("", p.save);
    box.type("Birch Water District");
    await box.leave();
    box.arrived("Birch Water District", 2);
    // The person saved again since: theirs is the change that stays.
    box.type("Birch Water District, Fresno");
    await box.leave();
    box.arrived("Birch Water District, Fresno", 3);
    expect(box.undo("Birch Water District", "")).toEqual({ ok: false, by: "you" });
    // Another person's save arrived since.
    box.arrived("Cobalt Credit Union", 4);
    expect(box.undo("Birch Water District, Fresno", "Birch Water District")).toEqual({ ok: false, by: "someone else" });
    expect(box.state.text).toBe("Cobalt Credit Union");
    expect(p.calls).toHaveLength(2);
    expect(changedSince("REFERENCE #2", "Neil Brooks")).toBe("“REFERENCE #2” was changed since by Neil Brooks and stays.");
    expect(changedSince("REFERENCE #2", "you")).toBe("“REFERENCE #2” was changed since by you and stays.");
  });

  it("the last write wins: another person's value replaces the box unless the person is typing in it", () => {
    const p = page();
    const box = new FieldBox("Net 30", p.save);
    box.arrived("Net 30", 1);
    box.arrived("Net 45", 2);
    expect(box.state).toMatchObject({ text: "Net 45", saved: "Net 45" });
    box.type("Net 60, typed");
    box.arrived("Net 90", 3);
    expect(box.state).toMatchObject({ text: "Net 60, typed", saved: "Net 90" });
  });

  it("the page going away mid-edit saves what was typed: leaving is the same save as a blur, and says so until it lands", async () => {
    const p = page();
    const box = new FieldBox("", p.save);
    box.type("Birch Water District");
    expect(box.unsaved).toBe(true);
    // The box's unmount calls leave(): a link, Back or Next question takes the box away without a blur.
    await box.leave();
    expect(p.calls).toEqual([{ value: "Birch Water District", before: "", undo: false }]);
    expect(box.unsaved).toBe(true);
    box.arrived("Birch Water District", 2);
    expect(box.unsaved).toBe(false);
  });
});
