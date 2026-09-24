import { describe, expect, it } from "vitest";
import { CANDIDATE_CHARS, candidateText } from "./rerank";

describe("candidateText", () => {
  const filler = "Our company has served public sector clients for many years across many regions. ".repeat(40);
  const late = "Backups are encrypted with AES-256 and restored in a quarterly disaster recovery test.";
  const requirement = "Describe how backups are encrypted and how disaster recovery is tested.";

  it("keeps a short answer whole", () => {
    expect(candidateText("Backups", late, requirement)).toBe(`Backups\n${late}`);
  });

  it("shows the judge the matching passage of a long answer, not its opening", () => {
    const text = candidateText("Backups", `${filler}${late} ${filler}`, requirement);
    expect(text.length).toBeLessThanOrEqual(CANDIDATE_CHARS);
    expect(text).toContain("AES-256");
    expect(text.startsWith("Backups\n…")).toBe(true);
  });

  it("falls back to the opening when nothing matches", () => {
    const text = candidateText("History", filler, "Quantum telemetry lattice");
    expect(text.startsWith("History\nOur company")).toBe(true);
  });
});
