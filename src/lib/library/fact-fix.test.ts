import { describe, expect, it } from "vitest";
import { certificationCheck } from "@/lib/governance/certifications";
import { fixFacts } from "./fact-fix";
import { DEFAULT_CERTIFICATIONS } from "@/lib/governance/certifications";

/** The shipped Facts set: HITRUST not held, ISO 27001 aligned. */
const D = DEFAULT_CERTIFICATIONS;

const blocked = (text: string) => certificationCheck(text, D).filter((f) => f.verdict === "blocked");

describe("fixFacts (Connor, 2026-09-24)", () => {
  it("takes ISO 27001 or HITRUST out of a list of standards", () => {
    for (const [text, want] of [
      ["TSI maintains SOC 2 Type II, ISO 27001, and PCI DSS 4.0 controls.", "TSI maintains SOC 2 Type II, and PCI DSS 4.0 controls."],
      ["TSI maintains SOC 2 Type II and ISO 27001:2022 controls.", "TSI maintains SOC 2 Type II controls."],
      ["Our program follows NIST CSF (ISO 27001) and HIPAA.", "Our program follows NIST CSF and HIPAA."],
      ["TSI holds HITRUST CSF certification, SOC 2 Type II and PCI DSS.", "TSI holds SOC 2 Type II and PCI DSS."],
    ]) {
      const r = fixFacts(text, D);
      expect(r.body, text).toBe(want);
      expect(blocked(r.body)).toEqual([]);
    }
  });

  it("removes a sentence whose claim is ISO 27001 or HITRUST alone", () => {
    const r = fixFacts("TSI protects data. TSI is ISO 27001 certified. Access is logged.", D);
    expect(r.body).toBe("TSI protects data. Access is logged.");
    expect(r.changes).toEqual([{ rule: "iso_hitrust_removed", before: "TSI is ISO 27001 certified.", after: "" }]);
  });

  it("names the standards generically where the sentence says how the program is built", () => {
    expect(fixFacts("Our cybersecurity infrastructure is based on ISO 27001:2022 standards, to bring all data security under formal management.", D).body).toBe(
      "Our cybersecurity infrastructure is based on industry-standard security frameworks, to bring all data security under formal management.",
    );
  });

  it("drops a bullet that held only the claim", () => {
    expect(fixFacts("Certifications:\n• SOC 2 Type II report\n• ISO 27001 certified\n• PCI DSS 4.0", D).body).toBe("Certifications:\n• SOC 2 Type II report\n• PCI DSS 4.0");
  });

  it("leaves what vendors or subcontractors must hold, and says so", () => {
    const text = "TSI requires subcontractors to maintain ISO 27001 certification or a SOC 2 Type II report.";
    const r = fixFacts(text, D);
    expect(r.body).toBe(text);
    expect(r.kept).toEqual([text]);
  });

  it("leaves 'aligned' alone", () => {
    const text = "TSI's controls are aligned with ISO 27001.";
    expect(fixFacts(text, D)).toEqual({ body: text, changes: [], kept: [] });
  });

  it("words SOC 2 as a report", () => {
    expect(fixFacts("TSI is SOC 2 Type II certified.", D).body).toBe("TSI holds a SOC 2 Type II report.");
    expect(fixFacts("TSI maintains its SOC 2 Type 2 certification annually.", D).body).toBe("TSI maintains its SOC 2 Type II report annually.");
    expect(fixFacts("We hold SOC 2 certification.", D).body).toBe("We hold a SOC 2 Type II report.");
    expect(fixFacts("Data sits in SOC 2 certified data centers.", D).body).toBe("Data sits in SOC 2 Type II audited data centers.");
    const r = fixFacts("Our SOC2 certification is renewed yearly.", D);
    expect(r.body).toBe("Our SOC 2 Type II report is renewed yearly.");
    expect(certificationCheck(r.body, D).filter((f) => /SOC/.test(f.claim_text))).toEqual([]);
  });

  it("changes nothing in a clean answer", () => {
    const text = "TSI holds a SOC 2 Type II report.\n\n1. HIPAA compliant\n2. PCI DSS 4.0";
    expect(fixFacts(text, D)).toEqual({ body: text, changes: [], kept: [] });
  });
});
