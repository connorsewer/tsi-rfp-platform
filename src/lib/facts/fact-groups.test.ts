import { describe, expect, it } from "vitest";
import { factGroups } from "./fact-groups";
import type { RegistryRow } from "./registry-list";

// D-637: Library › Facts's groups. A fact that became a certification after it was placed shows once, under Certifications.
const row = (fact_id: string, cert = false) => ({ fact_id, label: fact_id, certification: cert ? { standard: "pci_dss" } : null, certification_list: false, certification_elsewhere: false }) as unknown as RegistryRow;

describe("factGroups", () => {
  it("draws each fact once: Certifications first, then sections in order, then Other facts", () => {
    const g = factGroups([row("hc"), row("pci", true), row("rev")], [{ section_id: "s1", name: "Headcount", fact_ids: ["hc", "pci"] }]);
    expect(g.certifications.map((r) => r.fact_id)).toEqual(["pci"]);
    expect(g.sections.map((s) => [s.name, s.rows.map((r) => r.fact_id)])).toEqual([["Headcount", ["hc"]]]);
    expect(g.others.map((r) => r.fact_id)).toEqual(["rev"]);
  });
});
