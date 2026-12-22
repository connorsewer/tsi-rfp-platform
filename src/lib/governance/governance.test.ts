import { eq } from "drizzle-orm";
import { setFromList } from "./certification-set";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { content_items, facts_registry, policy_values, requirements, response_items, rfp_opportunities, workflow_events, type GovernanceFlag } from "@/lib/domain/schema";
import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import { policy } from "@/config/policy";
import { applyPolicyValues, resetPolicy } from "@/lib/policy/values";
import { extractNumbers, numberCheck } from "./numbers";
import { subjectOfRfp } from "@/lib/facts/resolve";
import { certificationCheck, versionCheck } from "./certifications";
import { trustFlags } from "./trust";
import { promiseCheck } from "./promises";
import { riskScore, runGovernance } from "./run";
import { registryOverlayView } from "./registry";
import { DEFAULT_CERTIFICATIONS } from "@/lib/governance/certifications";

/** The shipped Facts set: HITRUST not held, ISO 27001 aligned. */
const D = DEFAULT_CERTIFICATIONS;

/** Judge stub: fixed choices by option text, fixed probability for `noul`. */
function stubGateway(script: { choices?: string[]; probabilities?: number[]; throws?: boolean; confidence?: number } = {}): AiGateway & { questions: JudgeQuestion[][] } {
  const questions: JudgeQuestion[][] = [];
  let choiceIndex = 0;
  let noulIndex = 0;
  return {
    questions,
    async generate() {
      throw new Error("governance never calls generate");
    },
    async judge(_state, qs): Promise<JudgeResult> {
      if (script.throws) throw new Error("judge is unavailable");
      questions.push(qs);
      return {
        adapter: "typesafe",
        calibrated: true,
        answers: qs.map((q) => {
          if (q.kind === "choice") {
            const choice = script.choices?.[choiceIndex++] ?? q.options[0];
            return { kind: "choice" as const, id: q.id, choice, probabilities: { [choice]: 0.9 }, ...(script.confidence === undefined ? {} : { confidence: script.confidence }) };
          }
          return { kind: "noul" as const, id: q.id, probability: script.probabilities?.[noulIndex++] ?? 0.95 };
        }),
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 },
        ai_run_id: `stub-judge-${questions.length}`,
      };
    },
  };
}

const FACTS = [
  { fact_id: "managed-receivables", label: "Managed receivables", value_text: "$60B+", value_number: 60e9, unit: "USD", source: "registry", governance: "verified", note: null },
  { fact_id: "company-headcount", label: "Company headcount", value_text: "4,900", value_number: 4900, unit: null, source: "registry", governance: "verified", note: null },
  { fact_id: "pulse-denial-overturn", label: "PULSE denial overturn", value_text: "86%", value_number: 86, unit: "%", source: "registry", governance: "verified", note: null },
  { fact_id: "certifications", label: "Certifications", value_text: "SOC 2 Type II, HITRUST, FISMA, ISO 27001", value_number: null, unit: null, source: "registry", governance: "external-safe", note: null },
];

function seedFacts(db: Db) {
  for (const row of FACTS) db.insert(facts_registry).values(row).run();
  for (const row of demoOverlayRows()) db.insert(facts_registry).values(row).run();
}

function seed() {
  const db = openDb(":memory:");
  seedFacts(db);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Governance test", issuer_name: "Province of Testing" }).returning().get();
  const requirement = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your scale.", normalized_requirement: "describe your scale.", category: "company" })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, requirement_id: requirement.requirement_id };
}

function seedResponse(db: Db, rfp_id: string, requirement_id: string, response_text: string, extra: Partial<typeof response_items.$inferInsert> = {}) {
  return db
    .insert(response_items)
    .values({ rfp_id, requirement_id, response_text, confidence_profile: { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 }, ...extra })
    .returning()
    .get();
}

describe("extractNumbers", () => {
  it("reads the seven written forms with their unit and modifier", () => {
    const text = "We manage $60B+ in receivables, employ 4,900 people, overturn 86% of denials, run 10,000+ agents, have served over 50 years from 20 locations on ~$454M of revenue.";
    const found = extractNumbers(text);
    const by = (t: string) => found.find((n) => n.text === t);

    expect(by("$60B+")).toMatchObject({ value: 60e9, unit: "USD", modifier: "at_least" });
    expect(by("4,900 people")).toMatchObject({ value: 4900, unit: "people", modifier: "exact" });
    expect(by("86%")).toMatchObject({ value: 86, unit: "%", modifier: "exact" });
    expect(by("10,000+ agents")).toMatchObject({ value: 10000, unit: "agents", modifier: "at_least" });
    expect(by("over 50 years")).toMatchObject({ value: 50, unit: "years", modifier: "at_least" });
    expect(by("20 locations")).toMatchObject({ value: 20, unit: "locations", modifier: "exact" });
    expect(by("~$454M")).toMatchObject({ value: 454e6, unit: "USD", modifier: "approximate" });
  });

  it("keeps the surrounding sentence and skips a standard's own number", () => {
    const [mention] = extractNumbers("TSI holds SOC 2 Type II and manages $60B+ in receivables today.");
    expect(mention.text).toBe("$60B+");
    expect(mention.context).toContain("receivables");
    expect(mention.context.length).toBeLessThanOrEqual(80 + mention.text.length);
  });
});

describe("numberCheck", () => {
  it("is green when the number matches the fact the judge picked", async () => {
    const { db, rfp_id } = seed();
    const gateway = stubGateway({ choices: ["Managed receivables"] });
    const { flags } = await numberCheck(db, gateway, "TSI manages $60B+ in receivables.", "test", subjectOfRfp(db, rfp_id));
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ kind: "number_check", verdict: "green", fact_id: "managed-receivables" });
  });

  it("respects a floor: 61 billion still matches $60B+", async () => {
    const { db } = seed();
    const gateway = stubGateway({ choices: ["Managed receivables"] });
    const { flags } = await numberCheck(db, gateway, "TSI manages $61B in receivables.", "test");
    expect(flags[0].verdict).toBe("green");
  });

  it("doesn't stretch a floor past twice its value: $150B isn't backed by $60B+", async () => {
    const { db } = seed();
    const gateway = stubGateway({ choices: ["Managed receivables"] });
    const { flags } = await numberCheck(db, gateway, "TSI manages $150B in receivables.", "test");
    expect(flags[0].verdict).not.toBe("green");
  });

  it("is red for 4,900 and names the D1 overlay and the registry row it supersedes", async () => {
    const { db } = seed();
    const gateway = stubGateway({ choices: ["Company headcount"] });
    const { flags } = await numberCheck(db, gateway, "TSI employs 4,900 employees across the country.", "test");
    expect(flags[0].verdict).toBe("red");
    expect(flags[0].detail).toContain("registry says 10,000+ (D1 overlay)");
    expect(flags[0].detail).toContain("4,900");
  });

  it("holds at amber, not red, when Jev isn't confident which fact the number states (Jev audit step 7)", async () => {
    const { db } = seed();
    const unsure = await numberCheck(db, stubGateway({ choices: ["Company headcount"], confidence: 0.4 }), "TSI employs 4,900 employees across the country.", "test");
    expect(unsure.flags[0].verdict).toBe("amber");
    expect(unsure.flags[0].detail).toContain("could not confirm");
    const sure = await numberCheck(db, stubGateway({ choices: ["Company headcount"], confidence: 0.95 }), "TSI employs 4,900 employees across the country.", "test");
    expect(sure.flags[0].verdict).toBe("red");
  });

  it('is amber when the judge answers "none of these"', async () => {
    const { db } = seed();
    const gateway = stubGateway({ choices: ["none of these"] });
    const { flags } = await numberCheck(db, gateway, "TSI employs 4,900 employees.", "test");
    expect(flags[0].verdict).toBe("amber");
    expect(flags[0].detail).toContain("not in the registry yet");
  });

  it("is amber with no candidate at all", async () => {
    const { db } = seed();
    const gateway = stubGateway();
    const { flags, calls } = await numberCheck(db, gateway, "The contract runs for 7 years.", "test");
    expect(flags[0].verdict).toBe("amber");
    expect(calls).toBe(0);
  });

  it("falls back to exact matching when the judge is gone, and says so", async () => {
    const { db } = seed();
    const { flags, fallback } = await numberCheck(db, stubGateway({ throws: true }), "TSI employs 4,900 employees.", "test");
    expect(fallback).toBe(true);
    expect(flags[0].verdict).toBe("red");
    expect(flags[0].detail).toContain("no judge was available");
  });

  it("only flags, even when a \"reject\" was saved before it stopped being offered (D-255)", async () => {
    const { db } = seed();
    // A row saved before D-255, laid over the policy as the app does when it opens its database.
    db.insert(policy_values).values({ path: "governance.number_check_mode", value_json: "reject", approved_by: "connor.laughlin" }).run();
    applyPolicyValues(db);
    try {
      expect(policy.governance.number_check_mode.value).toBe("reject");
      const { flags } = await numberCheck(db, stubGateway({ throws: true }), "TSI employs 4,900 employees.", "test");
      expect(flags[0].verdict).toBe("red");
    } finally {
      resetPolicy(db, { path: "governance.number_check_mode", actor_id: "connor.laughlin" });
    }
  });
});

describe("certificationCheck", () => {
  it("flags the retired SSAE 16 and SAS 70 audit standards for Compliance (D-085)", () => {
    const flags = certificationCheck("Our SSAE 16 Type II and SAS-70 audits are current.", D);
    expect(flags.filter((f) => f.verdict === "amber" && /SSAE 18/.test(f.detail)).map((f) => f.claim_text)).toEqual(["SSAE 16", "SAS-70"]);
    expect(certificationCheck("We provide a SOC 1 Type II report under SSAE 18.", D).some((f) => /SSAE 18 in 2017/.test(f.detail))).toBe(false);
  });

  it("reads a holding word anywhere in the sentence, and every spelling of a standard (D-607)", () => {
    const blocked = (text: string) => certificationCheck(text, D).filter((f) => f.verdict === "blocked").map((f) => f.claim_text);
    expect(blocked("TSI's ISMS is aligned to ISO 27001 and independently certified.")).toEqual(["ISO 27001"]);
    expect(blocked("TSI is aligned to HITRUST and certified.")).toEqual(["HITRUST"]);
    expect(blocked("HITRUST-aligned and certified controls.")).toEqual(["HITRUST"]);
    expect(blocked("In alignment with ISO 27001, TSI is certified.")).toEqual(["ISO 27001"]);
    // A past form is held, and a person after "by" or "from" is the certifier, not the holder.
    expect(blocked("TSI aligns with ISO 27001 and has achieved certification.")).toEqual(["ISO 27001"]);
    expect(blocked("TSI aligns with ISO 27001 and has obtained certification.")).toEqual(["ISO 27001"]);
    expect(blocked("TSI is aligned to ISO 27001 and is fully certified by its auditors.")).toEqual(["ISO 27001"]);
    expect(blocked("TSI is aligned to ISO 27001 and was certified by an independent auditor.")).toEqual(["ISO 27001"]);
    // Claim text is the writer's own words, so the page can point at them.
    expect(blocked("TSI is ISO-IEC 27001 certified.")).toEqual(["ISO-IEC 27001 certified"]);
    expect(blocked("TSI is **HITRUST** certified.")).toEqual(["HITRUST** certified"]);
    // D-653: a word style on the standard (Dark blue, Light blue) changes nothing the check reads.
    expect(blocked("TSI is ISO [[run:dark-blue]]27001[[/run]] certified.")).toEqual(["ISO [[run:dark-blue]]27001[[/run]] certified"]);
    expect(blocked("TSI is [[run:light-blue]]**HITRUST**[[/run]] certified.")).toHaveLength(1);
    const amber = (text: string) => certificationCheck(text, D).filter((f) => f.verdict === "amber").map((f) => f.claim_text);
    expect(amber("TSI is SOC II Type 2 certified.")).toEqual(["SOC II Type 2 certified"]);
    expect(amber("TSI is SOC 2\u2013certified.")).toEqual(["SOC 2\u2013certified"]);
    // A holding word a held standard owns, before or after it, leaves "aligned" allowed.
    for (const text of [
      "TSI aligns with ISO 27001.",
      "TSI aligns with ISO 27001 and holds PCI DSS 4.0 certification.",
      "TSI aligns with HITRUST and is certified to PCI DSS.",
      "TSI aligns with ISO 27001; its SOC 2 Type II report and PCI DSS certification are current.",
      "TSI aligns with ISO 27001 and is HIPAA compliant.",
      // A holding word that is negated, still to come, or about people or another credential says nothing TSI holds.
      "While TSI is not certified, its controls are aligned to ISO 27001.",
      "TSI's controls align with HITRUST, and TSI is working toward certification.",
      "TSI aligns with ISO 27001, and its analysts hold CISSP certifications.",
      "TSI's program is aligned with HITRUST CSF, and certified staff review each control.",
      "TSI aligns with ISO 27001; certification is in progress.",
    ])
      expect(blocked(text), text).toEqual([]);
    // The "aligned" mention stays allowed. "ISO 27001 certification" itself was flagged before D-607 too (a claim word next to the standard).
    expect(blocked("TSI does not hold ISO 27001 certification; its ISMS is aligned to ISO 27001.")).toEqual(["ISO 27001 certification"]);
  });

  it("blocks every D3 variant", () => {
    const text = "TSI is HITRUST certified, HITRUST-certified, holds HITRUST CSF certification, is ISO 27001 certified and ISO/IEC 27001 certified.";
    const blocked = certificationCheck(text, D).filter((f) => f.verdict === "blocked");
    expect(blocked).toHaveLength(5);
    expect(blocked.every((f) => f.kind === "d3_certification")).toBe(true);
    expect(blocked.find((f) => /hitrust/i.test(f.claim_text))!.detail).toContain('TSI does not hold HITRUST. Say "TSI aligns with HITRUST" and name the controls TSI holds.');
    expect(blocked.find((f) => /iso/i.test(f.claim_text))!.detail).toContain('TSI does not hold ISO 27001. Say "TSI aligns with ISO 27001"');
  });

  it("blocks any HITRUST or ISO 27001 claim, and any mention not described as aligned", () => {
    const blocked = (text: string) => certificationCheck(text, D).filter((f) => f.verdict === "blocked");
    for (const text of [
      "TSI holds HITRUST CSF r2 certification.",
      "TSI has HITRUST r2 validated status.",
      "TSI is ISO 27001:2022 certified.",
      "TSI is ISO 27001 compliant.",
      "TSI is HITRUST certified.",
    ]) {
      expect(blocked(text), text).toHaveLength(1);
    }
    expect(blocked("TSI's controls are aligned with ISO 27001.")).toEqual([]);
    // D-596: "aligned" is allowed for HITRUST too, though TSI has no part in it; a claim of holding it is not.
    expect(blocked("TSI's controls are HITRUST aligned.")).toEqual([]);
    expect(blocked("TSI is HITRUST certified and aligned.")).toHaveLength(1);
    expect(blocked("TSI follows HITRUST.")).toHaveLength(1);
    expect(blocked("Our program shows alignment with ISO/IEC 27001. We are ISO 27001 certified.")).toHaveLength(1);
  });

  it("catches the claims the adversarial review got past it (D-050)", () => {
    const worst = (text: string) => certificationCheck(text, D).map((f) => f.verdict);
    // HITRUST however it is spelled, and ISO 27001 certified beside an unrelated "aligned".
    expect(worst("TSI is Hi Trust certified.")).toContain("blocked");
    expect(worst("TSI holds H-I-T-R-U-S-T.")).toContain("blocked");
    expect(worst("Our controls are aligned with NIST, and TSI is ISO 27001 certified.")).toContain("blocked");
    // Held standards claimed the wrong way, and standards the row doesn't name.
    for (const text of [
      "TSI is HIPAA certified.",
      "TSI is SOC 2 certified.",
      "TSI holds SOC 2 Type II certification.",
      "TSI holds PCI DSS Level 1 certification.",
      "TSI is NIST CSF certified.",
      "TSI is FedRAMP authorized.",
      "TSI is StateRAMP certified.",
      "TSI holds ISO 9001 and ISO/IEC 27701.",
      "TSI meets CMMC Level 2.",
    ]) {
      expect(worst(text), text).toContain("amber");
    }
  });

  it("D-596: allows saying TSI aligns with a standard it does not hold, with no flag, so Approve clean takes it", () => {
    for (const text of [
      "TSI's controls are aligned with ISO 27001.",
      "TSI is ISO 27001 aligned.",
      "TSI aligns with HITRUST and supports it with SOC 2 Type II controls.",
      "TSI is HITRUST aligned.",
      "Our controls are aligned with HITRUST CSF.",
      "Our program is in alignment with HITRUST.",
      "Our security program is supported by ISO 27001-aligned controls.",
      "Our security program is supported by HITRUST controls.",
      "TSI aligns with NIST CSF, ISO 27001 and HITRUST.",
      "TSI aligns with the HITRUST CSF.",
      "The environment is supported by SOC 2 Type II, ISO 27001:2022, PCI DSS, and SSAE 18 controls.",
      "Our program is supported by HITRUST, ISO 27001 and NIST controls.",
    ]) {
      expect(certificationCheck(text, D), text).toEqual([]);
    }
  });

  it("D-596: still blocks a claim of holding it, however it sits beside \"aligned\"", () => {
    for (const text of [
      "TSI is HITRUST certified.",
      "TSI holds HITRUST r2 validated status.",
      "TSI is ISO 27001 certified and aligned.",
      "TSI follows HITRUST.",
      "We are aligned with NIST. TSI is HITRUST certified.",
      // The alignment has to be about this standard, and nothing beside it may claim holding it.
      "TSI holds HITRUST and aligns with NIST CSF.",
      "TSI is certified to HITRUST, aligned with NIST.",
      "TSI was accredited by HITRUST; aligned controls follow.",
      "TSI is HITRUST compliant, aligned with NIST.",
      "TSI is HITRUST compliant.",
      "TSI aligns with HITRUST and holds ISO 27001.",
      "TSI is accredited to ISO 27001 aligned controls.",
      "TSI aligns with NIST and is certified to HITRUST.",
      "Our program is supported by strong controls and HITRUST.",
      "Our program is supported by SOC 2 and HITRUST certification.",
      "Our program is supported by SOC 2, and TSI holds ISO 27001 controls.",
    ]) {
      expect(certificationCheck(text, D).map((f) => f.verdict), text).toContain("blocked");
    }
  });

  it("D-622: a plain mention of a law is not a claim; words of holding it still are", () => {
    const noHipaa = setFromList("SOC 2 Type II; HIPAA aligned; PCI DSS not held");
    const blockedIn = (text: string) => certificationCheck(text, noHipaa).filter((f) => f.verdict === "blocked").map((f) => f.claim_text);
    expect(blockedIn("TSI will operate under controls, including applicable HIPAA, CMS, coding and billing requirements.")).toEqual([]);
    expect(blockedIn("TSI confirms the capability to support HL7 and HIPAA-compliant EDI transactions.")).toEqual([]);
    expect(blockedIn("TSI is compliant with HIPAA.")).toEqual([]);
    expect(blockedIn("TSI is HIPAA certified.")).toEqual(["HIPAA certified"]);
    expect(blockedIn("TSI holds HIPAA certification.")).not.toEqual([]);
    // Only laws are exempt: a certificate TSI does not hold stays blocked on a bare mention, unless aligned (D-596).
    expect(blockedIn("Payments follow applicable PCI DSS requirements.")).not.toEqual([]);
    expect(blockedIn("TSI is PCI DSS compliant.")).toEqual(["PCI DSS compliant"]);
    expect(blockedIn("TSI is PCI DSS aligned.")).toEqual([]);
    // HITRUST and ISO 27001 keep the D3 reading: a mention not described as aligned is still a claim.
    expect(blockedIn("TSI follows HITRUST.")).toEqual(["HITRUST"]);
  });

  it("D-622: a claim about a certificate TSI does not hold stays blocked, whatever word it uses", () => {
    const notHeld = setFromList("SOC 2 Type II; FedRAMP not held; StateRAMP not held; SOC 3 not held; PCI DSS not held");
    for (const sentence of [
      "TSI is FedRAMP authorized.",
      "Our FedRAMP authorization covers the service.",
      "We hold a current StateRAMP authorization.",
      "TSI is a PCI DSS Level 1 service provider.",
      "We maintain our SOC 3 report.",
      "Our FedRAMP Moderate environment hosts the data.",
    ]) {
      expect(certificationCheck(sentence, notHeld).map((f) => f.verdict), sentence).toContain("blocked");
    }
  });

  it("follows the fact: a held standard is no longer blocked, and aligned stays allowed whatever the position", () => {
    expect(certificationCheck("TSI is HITRUST aligned.", setFromList("HITRUST aligned, ISO 27001 aligned"))).toEqual([]);
    expect(certificationCheck("TSI is HITRUST certified.", setFromList("HITRUST aligned")).map((f) => f.verdict)).toEqual(["blocked"]);
  });

  it("leaves the allowed phrasings alone", () => {
    for (const text of [
      "TSI is HIPAA compliant and holds a SOC 2 Type II report.",
      "TSI complies with PCI DSS 4.0 and FISMA.",
    ]) {
      expect(certificationCheck(text, D), text).toEqual([]);
    }
    expect(certificationCheck("TSI is PCI DSS Level 1.", setFromList("PCI DSS 4.0 Level 1"))).toEqual([]);
  });

  it("is amber for a certification the registry row does not list", () => {
    const flags = certificationCheck("TSI maintains SOC 2 Type II and HIPAA controls.", setFromList("FISMA, NIST CSF 2.0, HIPAA"));
    const soc = flags.find((f) => /SOC/i.test(f.claim_text));
    expect(soc).toMatchObject({ verdict: "amber" });
    expect(soc!.detail).toContain("needs Compliance confirmation");
    expect(flags.find((f) => /HIPAA/i.test(f.claim_text))).toBeUndefined();
  });
});

describe("trustFlags", () => {
  it("maps every trust status to a verdict", () => {
    const { db, rfp_id, requirement_id } = seed();
    const ids = (["approved_trusted", "review_needed", "stale"] as const).map(
      (trust_status) =>
        db
          .insert(content_items)
          .values({ title: `Item ${trust_status}`, content_type: "atomic_answer", content_text_or_reference: "body", content_hash: trust_status, trust_status, origin: "responsive_export" })
          .returning()
          .get().content_item_id,
    );
    const item = seedResponse(db, rfp_id, requirement_id, "Any text.", { source_content_item_ids: [...ids, "gone"] });
    const flags = trustFlags(db, item);
    expect(flags.map((f) => f.verdict)).toEqual(["green", "amber", "red", "amber"]);
    expect(flags[1].detail).toContain("Not approved: review_needed");
  });
});

describe("promiseCheck", () => {
  const sources = [{ content_item_id: "c1", title: "Service levels", text: "TSI responds to escalations within five business days." }];

  it("is red for a recovery guarantee, whatever the sources say", async () => {
    const gateway = stubGateway({ probabilities: [1] });
    const { flags } = await promiseCheck(gateway, "We guarantee a 30% lift in recovery.", sources, "test");
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ kind: "promise_expansion", verdict: "red" });
    expect(flags[0].detail).toContain("Compliance");
  });

  it("is amber below the promise line and red when contradicted", async () => {
    const gateway = stubGateway({ probabilities: [0.5, 0.1] });
    const { flags, promise_risk } = await promiseCheck(
      gateway,
      "TSI will respond within five business days. TSI will always answer within one hour.",
      sources,
      "test",
    );
    expect(flags.map((f) => f.verdict)).toEqual(["amber", "red"]);
    expect(promise_risk).toBe(0);
  });

  it("leaves a supported commitment alone", async () => {
    const gateway = stubGateway({ probabilities: [0.95] });
    const { flags, promise_risk } = await promiseCheck(gateway, "TSI will respond within five business days.", sources, "test");
    expect(flags).toHaveLength(0);
    expect(promise_risk).toBe(1);
  });
});

describe("runGovernance", () => {
  it("appends its flags, keeps citation_check, and records the event", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const citation: GovernanceFlag = { kind: "citation_check", verdict: "green", claim_text: "A cited claim.", detail: "Read as supports at 0.91." };
    const item = seedResponse(db, rfp_id, requirement_id, "TSI employs 4,900 employees and is HITRUST certified.", { governance_flags: [citation] });

    const result = await runGovernance(db, stubGateway({ choices: ["Company headcount"] }), item.response_item_id, "run-1");
    const saved = db.select().from(response_items).where(eq(response_items.response_item_id, item.response_item_id)).get()!;

    expect(saved.governance_flags).toContainEqual(citation);
    expect(saved.governance_flags.filter((f) => f.kind === "number_check")).toHaveLength(1);
    expect(saved.governance_flags.filter((f) => f.kind === "d3_certification").some((f) => f.verdict === "blocked")).toBe(true);
    expect(saved.status).toBe("needs_domain_review");
    expect(saved.required_domain_reviews).toContain("compliance");
    expect(saved.risk_score).toBe(result.risk_score);

    const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "response_item.governance_checked")).get();
    expect(event?.related_object_id).toBe(item.response_item_id);

    // A second run replaces its own flags and still leaves the citation one alone.
    await runGovernance(db, stubGateway({ choices: ["Company headcount"] }), item.response_item_id, "run-2");
    const again = db.select().from(response_items).where(eq(response_items.response_item_id, item.response_item_id)).get()!;
    expect(again.governance_flags.filter((f) => f.kind === "number_check")).toHaveLength(1);
    expect(again.governance_flags.filter((f) => f.kind === "citation_check")).toHaveLength(1);
  });

  it("scores risk from the verdict counts", () => {
    expect(riskScore({ green: 5, amber: 0, red: 0, blocked: 0 })).toBe(1);
    expect(riskScore({ green: 0, amber: 2, red: 0, blocked: 0 })).toBe(2);
    expect(riskScore({ green: 0, amber: 0, red: 0, blocked: 2 })).toBe(5);
  });
});

describe("registryOverlayView", () => {
  it("pairs the overlay rows with what they supersede, signed off since Connor settled them (2026-09-24)", () => {
    const { db } = seed();
    const rows = registryOverlayView(db);
    const overlay = rows.find((r) => r.fact_id === "demo-d1-company-headcount")!;
    expect(overlay.pending_sign_off).toBe(false);
    expect(overlay.source).toBe("D1 overlay");
    expect(overlay.supersedes).toMatchObject({ fact_id: "company-headcount", value_text: "4,900" });
    expect(rows.find((r) => r.fact_id === "company-headcount")!.superseded_by?.value_text).toBe("10,000+");
  });
});

describe("versionCheck (D-051)", () => {
  it("flags a standard cited at a version the certifications row doesn't hold", () => {
    const flags = versionCheck("TSI is PCI DSS 3.2.1 compliant and maps controls to NIST CSF v1.1. It holds PCI DSS 4.0.", setFromList("SOC 2 Type II, NIST CSF 2.0, PCI DSS 4.0"));
    expect(flags.map((f) => f.claim_text)).toEqual(["PCI DSS 3.2.1", "NIST CSF v1.1"]);
    expect(flags.every((f) => f.verdict === "amber" && f.detail.includes("not the version TSI holds"))).toBe(true);
    expect(versionCheck("PCI DSS 4.0.1 and PCI compliance", setFromList("PCI DSS 4.0"))).toEqual([]);
    expect(certificationCheck("We follow PCI DSS 3.2.", setFromList("PCI DSS 4.0")).some((f) => f.claim_text === "PCI DSS 3.2")).toBe(true);
  });
});
