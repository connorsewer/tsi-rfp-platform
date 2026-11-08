import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { Evidence } from "@/lib/evidence/load";
import { clearEvidenceCache, evidenceGeneration, freshEvidence, keptEvidence, storeEvidence, subscribeEvidence } from "./evidence-cache";

const said = (message: string): Evidence => ({ kind: "missing", message });

describe("the evidence panel's memory", () => {
  it("keeps what a reference showed on screen while it is read again after a write, and only for that reference", () => {
    storeEvidence("item:a:r1", said("version 1"));
    storeEvidence("item:b:r2", said("other answer"));
    const before = evidenceGeneration();
    let told = 0;
    const stop = subscribeEvidence(() => told++);
    clearEvidenceCache();
    stop();
    expect(told).toBe(1);
    expect(evidenceGeneration()).toBe(before + 1);
    // Read again, but the panel does not empty while it is.
    expect(freshEvidence("item:a:r1")).toBeUndefined();
    expect(keptEvidence("item:a:r1")).toEqual(said("version 1"));
    // Never another reference's evidence.
    expect(keptEvidence("item:c:r3")).toBeUndefined();
    storeEvidence("item:a:r1", said("version 2"));
    expect(freshEvidence("item:a:r1")).toEqual(said("version 2"));
    expect(keptEvidence("item:a:r1")).toBeUndefined();
    expect(keptEvidence("item:b:r2")).toEqual(said("other answer"));
  });

  it("keeps the last reading across two writes in a row", () => {
    storeEvidence("fact:f1", said("12 years"));
    clearEvidenceCache();
    clearEvidenceCache();
    expect(keptEvidence("fact:f1")).toEqual(said("12 years"));
  });
});

/** Every write a person or Ask makes reaches the shared clear, so a new act cannot forget it. */
describe("where the panel's memory is cleared", () => {
  const read = (file: string) => fs.readFileSync(file, "utf8");
  const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

  it("after an act's Undo toast commits, an act that offers Undo, and either Undo", () => {
    const undo = read("src/components/shell/undo.tsx");
    expect(between(undo, "const write = useCallback", "const flush")).toContain("clearEvidenceCache()");
    const offer = between(undo, "const offer = useCallback", "const api");
    expect(offer.match(/clearEvidenceCache\(\)/g)).toHaveLength(2);
  });

  it("after an Ask card press and Undo this turn", () => {
    const panel = read("src/components/ask/ask-panel.tsx");
    expect(between(panel, "const pressCard = useCallback", "const takeBack")).toContain("clearEvidenceCache()");
    expect(between(panel, "const takeBack = useCallback", "[undoTurn, router]")).toContain("clearEvidenceCache()");
  });

  it("when an Ask turn seen running settles", () => {
    expect(between(read("src/components/ask/land.ts"), "export function Landing", "useEffect(() => arrive(pathname)")).toContain("if (settled) clearEvidenceCache()");
  });
});
