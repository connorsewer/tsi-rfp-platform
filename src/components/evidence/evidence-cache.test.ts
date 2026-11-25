import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { Evidence } from "@/lib/evidence/load";
import { EVIDENCE_SHAPE, fitsShape } from "@/lib/evidence/shape";
import { clearEvidenceCache, dropKept, EVIDENCE_NOT_LOADED, evidenceGeneration, freshEvidence, keptEvidence, storeEvidence, subscribeEvidence } from "./evidence-cache";

const said = (message: string): Evidence => ({ kind: "missing", message, shape: EVIDENCE_SHAPE }) as Evidence;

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

  it("keeps nothing more than one write old", () => {
    storeEvidence("fact:f1", said("12 years"));
    clearEvidenceCache();
    expect(keptEvidence("fact:f1")).toEqual(said("12 years"));
    // A second write before the read again lands: the reading from two writes ago is not shown.
    clearEvidenceCache();
    expect(keptEvidence("fact:f1")).toBeUndefined();
    expect(freshEvidence("fact:f1")).toBeUndefined();
  });

  it("says a failed read in one sentence", () => {
    expect(EVIDENCE_NOT_LOADED).toBe("The evidence did not load.");
  });

  it("drops what a reference kept when its read again fails, so the panel shows the failure", () => {
    storeEvidence("fact:f2", said("before"));
    clearEvidenceCache();
    dropKept("fact:f2");
    expect(keptEvidence("fact:f2")).toBeUndefined();
  });
});

/** Every write a person or Ask makes reaches the shared clear, so a new act cannot forget it. */
describe("tripwire: where the panel's memory is cleared, read from the source", () => {
  const read = (file: string) => fs.readFileSync(file, "utf8");
  const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

  it("tripwire: after an act's Undo toast commits, an act that offers Undo, and either Undo", () => {
    const undo = read("src/components/shell/undo.tsx");
    expect(between(undo, "const write = useCallback", "const flush")).toContain("clearEvidenceCache()");
    const offer = between(undo, "const offer = useCallback", "const api");
    expect(offer.match(/clearEvidenceCache\(\)/g)).toHaveLength(2);
  });

  it("tripwire: after an Ask card press and Undo this turn", () => {
    const panel = read("src/components/ask/ask-panel.tsx");
    expect(between(panel, "const pressCard = useCallback", "const takeBack")).toContain("clearEvidenceCache()");
    expect(between(panel, "const takeBack = useCallback", "[undoTurn, router]")).toContain("clearEvidenceCache()");
  });

  it("tripwire: when an Ask turn seen running settles", () => {
    expect(between(read("src/components/ask/land.ts"), "export function Landing", "useEffect(() => arrive(pathname)")).toContain("if (settled) clearEvidenceCache()");
  });

  it("never hands out evidence read under another build: a fact read before D-574 is read again, not shown", () => {
    // What the panel held overnight in a tab open across the D-574 deploy: no shape stamp, delete_refused, no delete.
    const before574 = { kind: "fact", fact: { fact_id: "f3" }, delete_refused: null } as unknown as Evidence;
    storeEvidence("fact:f3", before574);
    expect(freshEvidence("fact:f3")).toBeUndefined();
    const older = { kind: "missing", message: "12 years", shape: EVIDENCE_SHAPE - 1 } as unknown as Evidence;
    storeEvidence("fact:f4", older);
    clearEvidenceCache();
    expect(keptEvidence("fact:f4")).toBeUndefined();
    storeEvidence("fact:f4", said("12 years"));
    expect(freshEvidence("fact:f4")).toEqual(said("12 years"));
  });

  it("reads a shape only from a stamp that matches", () => {
    expect(fitsShape({ kind: "missing", shape: EVIDENCE_SHAPE })).toBe(true);
    expect(fitsShape({ kind: "missing" })).toBe(false);
    expect(fitsShape(null)).toBe(false);
    expect(fitsShape("x")).toBe(false);
  });

  it("the panel shows a reload line, never the evidence, when a read comes back in another shape", () => {
    const panel = fs.readFileSync("src/components/evidence/evidence-panel.tsx", "utf8");
    expect(panel).toMatch(/if \(!fitsShape\(data\)\) \{[\s\S]*?EVIDENCE_NEEDS_RELOAD[\s\S]*?return;[\s\S]*?\}\s*storeEvidence\(ev, data\)/);
    const route = fs.readFileSync("src/app/api/evidence/route.ts", "utf8");
    expect(route).toContain("shape: EVIDENCE_SHAPE");
    expect(route).toContain('"Cache-Control": "no-store"');
  });
});
