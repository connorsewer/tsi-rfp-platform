import { certificationCheck } from "@/lib/governance/certifications";
import type { CertificationSet } from "@/lib/governance/certification-set";

/**
 * TSI holds neither ISO 27001 nor HITRUST, and SOC 2 is a report, not a
 * certification. The library's answers say otherwise in places. This rewrites those sentences
 * so a person can read every change before it is applied (scripts/fix-library-facts.ts).
 *
 * - A claim that TSI holds ISO 27001 or HITRUST comes out: the list item when the sentence
 *   lists other standards, otherwise the sentence.
 * - A sentence about what vendors or subcontractors must hold is left alone and reported.
 * - "SOC 2 certified" and "SOC 2 certification" become the SOC 2 Type II report.
 */

export type FixRule = "iso_hitrust_removed" | "soc2_wording";

export interface FixChange {
  rule: FixRule;
  before: string;
  /** Empty when the sentence was removed. */
  after: string;
}

export interface FixResult {
  body: string;
  changes: FixChange[];
  /** Sentences that name ISO 27001 or HITRUST but are about someone else, left as they are. */
  kept: string[];
}

const TOKEN = String.raw`(?:ISO(?:\/IEC)?[\s-]*27001(?::\d{4})?|H[\s-]?I[\s-]?T[\s-]?R[\s-]?U[\s-]?S[\s-]?T(?:[\s-]+CSF)?)(?:[\s-]+(?:r2|i1|e1|certified|certification|compliant|compliance|validated|validation|accredited|assessed))*`;
const OTHER_STANDARD = /\b(?:SOC\s?[123]|PCI|HIPAA|NIST|FISMA|FedRAMP|StateRAMP|TX-?RAMP|CJIS|GLBA|FDCPA|ISO(?:\/IEC)?[\s-]*(?!27001)\d{4,5})\b/i;
/** About what someone else holds or must hold, not a claim about TSI. */
const ABOUT_OTHERS = /\b(?:subcontract\w*|vendors?|suppliers?|third[\s-]part(?:y|ies)|partners?|providers?|hosting|data cent(?:er|re)s?|AWS|Azure|Microsoft|colocation)\b/i;

const isIsoHitrustBlock = (sentence: string, held: CertificationSet) =>
  certificationCheck(sentence, held).some((f) => f.verdict === "blocked" && /ISO|H[\s-]?I[\s-]?T/i.test(f.claim_text));

/**
 * "based on ISO 27001:2022 standards" describes how the program is built, and the rest of the
 * sentence still says something true. Name the standards generically instead of losing it.
 */
function generalize(sentence: string, held: CertificationSet): string | null {
  const out = sentence.replace(new RegExp(String.raw`\b(based on|built on|modell?ed on|designed around|follows|following)\s+(?:the\s+)?${TOKEN}\s+(?:standards?|framework|controls|guidelines|principles)`, "gi"), "$1 industry-standard security frameworks");
  return out !== sentence && !isIsoHitrustBlock(out, held) ? out : null;
}

/** Takes the ISO 27001 / HITRUST item out of a list of standards; null when it isn't in one. */
function removeFromList(sentence: string, held: CertificationSet): string | null {
  if (!OTHER_STANDARD.test(sentence)) return null;
  let out = sentence;
  const patterns = [
    new RegExp(String.raw`\s*\(${TOKEN}\)`, "gi"),
    new RegExp(String.raw`,?\s+(?:and|or|&)\s+${TOKEN}`, "gi"),
    new RegExp(String.raw`,\s*${TOKEN}(?=\s*(?:,|\b(?:and|or)\b))`, "gi"),
    new RegExp(String.raw`${TOKEN}\s*,\s*`, "gi"),
    new RegExp(String.raw`${TOKEN}\s+(?:and|or|&)\s+`, "gi"),
  ];
  for (const re of patterns) out = out.replace(re, "");
  if (out === sentence || isIsoHitrustBlock(out, held)) return null;
  // "SOC 2, and PCI" after a middle item went: tidy the comma.
  return out.replace(/,\s*,/g, ",").replace(/\s{2,}/g, " ");
}

const SOC2 = String.raw`SOC[\s-]?2(?:[\s-]+Type[\s-]+(?:II|2))?`;
const VERB: Record<string, string> = { is: "holds", are: "hold", remains: "holds", "has been": "holds", "have been": "hold" };

function socWording(sentence: string): string {
  return sentence
    .replace(new RegExp(String.raw`\b(is|are|remains|has been|have been)\s+${SOC2}[\s-]+certified\b`, "gi"), (_m, verb: string) => `${VERB[verb.toLowerCase()]} a SOC 2 Type II report`)
    .replace(new RegExp(String.raw`\b(maintains|maintain|holds|hold|has|have|achieved|obtained|received|earned)\s+(?:(an?|its|our|their)\s+)?${SOC2}[\s-]+certifications?\b`, "gi"), (_m, verb: string, det?: string) => `${verb} ${det && !/^an?$/i.test(det) ? det : "a"} SOC 2 Type II report`)
    .replace(new RegExp(String.raw`\b${SOC2}[\s-]+certifications?\b`, "gi"), "SOC 2 Type II report")
    .replace(new RegExp(String.raw`\b${SOC2}[\s-]+certified\b`, "gi"), "SOC 2 Type II audited");
}

/** Sentences with the space after them, so joining them back gives the same text. */
const pieces = (line: string) => line.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [line];

/** `held` is the Facts set the sentences are read against (D-596). */
export function fixFacts(body: string, held: CertificationSet): FixResult {
  const changes: FixChange[] = [];
  const kept: string[] = [];
  const lines = body.split("\n").map((line) => {
    const out = pieces(line).map((piece) => {
      const trail = /\s*$/.exec(piece)![0];
      const sentence = piece.slice(0, piece.length - trail.length);
      let now = sentence;
      if (isIsoHitrustBlock(now, held)) {
        if (ABOUT_OTHERS.test(now)) kept.push(now.trim());
        else {
          const listed = generalize(now, held) ?? removeFromList(now, held);
          changes.push({ rule: "iso_hitrust_removed", before: now.trim(), after: listed?.trim() ?? "" });
          if (listed === null) return "";
          now = listed;
        }
      }
      const soc = socWording(now);
      if (soc !== now) {
        changes.push({ rule: "soc2_wording", before: now.trim(), after: soc.trim() });
        now = soc;
      }
      return now + trail;
    });
    const joined = out.join("");
    // A line (or bullet) whose only sentence went goes with it.
    if (line.trim() && /^\s*(?:[•*-]|\d+\.)?\s*$/.test(joined)) return null;
    return joined.replace(/\s+$/, line.match(/\s*$/)![0]);
  });
  return { body: lines.filter((l): l is string => l !== null).join("\n").replace(/\n{3,}/g, "\n\n").trim(), changes, kept };
}
