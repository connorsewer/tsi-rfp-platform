import type { LineOfBusiness } from "@/lib/domain/enums";
import type { PortalMatch, PortalNotice } from "./types";

/**
 * D-143. The saved searches: which public notices are TSI's kind of work. Deterministic word and
 * code rules, no model: a portal publishes thousands of notices a day, and the arrival read
 * (AI-TASK-001 plus Jev) runs only on the few kept here. Pure.
 *
 * A phrase in the title counts 3, in the description 1, and a code that names the work (NAICS
 * 561440 collection agencies) counts 3. A notice is kept at 3 or more, so one passing mention in
 * a long description never pulls a notice in. Exclusions take out look-alikes first ("waste
 * collection", "911 call center" construction) so they can't match.
 */

export interface SavedSearch {
  line_of_business: LineOfBusiness;
  name: string;
  phrases: string[];
  /** Codes that name this work on their own, e.g. NAICS 561440. */
  codes?: Array<{ scheme: string; code: string }>;
}

export const SAVED_SEARCHES: SavedSearch[] = [
  {
    line_of_business: "ARM",
    name: "Collections",
    phrases: [
      "debt collection", "collection agency", "collection agencies", "collection services", "collections services", "collection service",
      "delinquent accounts", "delinquent debt", "delinquent tax", "delinquent taxes", "delinquent toll", "delinquent receivables", "past due accounts",
      "accounts receivable management", "receivables management", "accounts receivable recovery", "third party collection", "third party collections",
      "outside collection", "outside collections", "secondary collection", "secondary collections", "primary collection", "bad debt",
      "default resolution", "private collection agency", "debt recovery", "debt collector", "tax collection services", "collections placement", "cost recovery services",
      "collections", "collections agency", "debt collections", "tax collections", "delinquent account", "account recovery", "accounts receivable",
      "accounts receivables", "ar outsourcing", "ar recovery", "pre default", "first placement", "court debt",
      "agence de recouvrement", "services de recouvrement", "service de recouvrement", "recouvrement de creances", "recouvrement des creances",
      "collection de creances", "recouvrement de dette", "recouvrement de dettes", "recouvrement des comptes", "comptes impayes", "comptes en souffrance",
      "perception des amendes", "creances fiscales",
    ],
    // UNSPSC 84101704 is debt collection services, as SEAO and CanadaBuys tag it.
    codes: [{ scheme: "naics", code: "561440" }, { scheme: "psc", code: "R705" }, { scheme: "unspsc", code: "84101704" }],
  },
  {
    line_of_business: "HCRCM",
    name: "Healthcare revenue cycle",
    phrases: [
      "revenue cycle", "early out", "self pay", "extended business office", "ems billing", "ambulance billing", "medical billing",
      "patient accounts", "patient financial services", "hospital billing", "insurance billing", "denial management", "denials management",
      "workers compensation recovery", "third party liability", "medicaid billing", "professional fee billing", "coding and billing",
      "billing and collection services", "emergency medical services billing", "workers compensation billing", "workers comp", "complex claims",
      "centralized billing office", "underpayment", "underpayments", "340b", "motor vehicle accident", "clinical charge", "reimbursement services",
    ],
  },
  {
    line_of_business: "CXBPO",
    name: "Contact center",
    phrases: [
      "call center", "call centre", "contact center", "contact centre", "answering service", "answering services", "after hours answering",
      "telephone answering", "switchboard services", "switchboard operator", "quitline", "quit line", "hotline services", "customer service center",
      "customer contact center", "customer care center", "311 call", "business process outsourcing", "inbound call", "outbound call",
      "call answering", "phone answering", "customer contact", "support line", "crisis line", "hotline", "message processing",
      "citation processing", "automated call",
    ],
    codes: [{ scheme: "naics", code: "561422" }, { scheme: "naics", code: "561421" }],
  },
  {
    line_of_business: "LOAN_SERVICING",
    name: "Loan servicing",
    phrases: ["loan servicing", "loan servicer", "student loan", "student loans", "student financial assistance", "loan portfolio servicing", "loan administration services", "loss mitigation", "defaulted loan", "defaulted loans"],
  },
  {
    line_of_business: "DEBTNEXT",
    name: "Receivables software",
    phrases: [
      "collections software", "collection software", "accounts receivable software", "receivables software", "collection management system",
      "debt management system", "agency management", "debt sale platform", "collections platform", "receivables management system",
    ],
  },
];

/** Look-alikes taken out before matching, so "waste collection services" never reads as collections. */
const EXCLUDE = [
  "waste collection", "garbage collection", "refuse collection", "trash collection", "recycling collection", "recyclables collection", "solid waste",
  "yard waste", "organics collection", "leaf collection", "brush collection", "bulk collection", "curbside collection", "sample collection",
  "specimen collection", "data collection", "blood collection", "fare collection", "toll collection system", "sewer collection", "wastewater collection",
  "water collection", "stormwater", "art collection", "museum collection", "library collection", "collection development", "evidence collection",
  "art collections", "museum collections", "library collections", "special collections", "permanent collections", "waste collections", "garbage collections",
  "recycling collections", "refuse collections", "curbside collections", "trash collections", "bulk collections", "sample collections", "data collections",
  "911 call center", "911 center", "emergency communications center", "e911", "call center furniture", "call center console",
  "logiciel de centre d appels", "logiciel de centre d appel", "equipement de telephonie", "collections des bibliotheques", "collections patrimoniales",
  "collections museales",
];

/** A title with one of these words is buying a thing or a building, not a service TSI runs. */
const TITLE_VETO = [
  "construction", "renovation", "furniture", "hvac", "roofing", "paving", "carts", "containers", "equipment", "consoles", "radio", "radios",
  // Emergency dispatch is 911 work, not a contact center TSI runs.
  "911", "9 1 1", "repartition", "travaux", "equipement", "mobilier",
  // Buying a contact-center system or cloud software, in French, not a service TSI runs.
  "systeme", "logiciel", "logiciels", "infonuagique", "infonuagiques", "plateforme",
];

/** Buyers whose contact centers TSI's healthcare line runs: hospitals and VA medical centers. */
const HOSPITAL = ["hospital", "hospitals", "vamc", "medical center", "health system", "health care", "healthcare", "clinic", "clinics"];

/** Buyer or title words that make a collections notice healthcare work (TSI's HCRCM line). */
const HEALTH = ["hospital", "health", "healthcare", "medical", "patient", "patients", "clinic", "ems", "ambulance", "medicaid", "medicare", "physician", "physicians", "va medical center", "vamc"];

export const KEEP_AT = 3;

/** Lowercase, accents off, punctuation to spaces, padded so phrases match whole words. */
export function norm(s: string): string {
  return ` ${s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

const has = (text: string, phrase: string) => text.includes(norm(phrase));

function strip(text: string): string {
  let t = text;
  for (const x of EXCLUDE) t = t.split(norm(x)).join("  ");
  return t;
}

/** TSI Canada is a small operation that bids debt collection only (Connor, 25 Sep): a Canadian notice is kept only on the collections search. */
const CANADA_SEARCHES: ReadonlySet<LineOfBusiness> = new Set(["ARM"]);

/** The search a notice matches best, or null when it isn't TSI's kind of work. */
export function matchNotice(n: Pick<PortalNotice, "title" | "description" | "buyer" | "codes"> & { country?: PortalNotice["country"] }): PortalMatch | null {
  const canada = n.country === "CA";
  const title = norm(n.title);
  if (TITLE_VETO.some((w) => title.includes(norm(w)))) return null;
  const t = strip(title);
  const d = strip(norm(n.description.slice(0, 8000)));
  let best: PortalMatch | null = null;
  for (const s of SAVED_SEARCHES) {
    if (canada && !CANADA_SEARCHES.has(s.line_of_business)) continue;
    let score = 0;
    const matched: string[] = [];
    for (const p of s.phrases) {
      const inTitle = has(t, p);
      const inBody = !inTitle && has(d, p);
      if (inTitle || inBody) {
        score += inTitle ? 3 : 1;
        matched.push(p);
      }
    }
    for (const c of s.codes ?? []) {
      if ((n.codes[c.scheme] ?? []).some((x) => x.replace(/^\*/, "") === c.code)) {
        score += 3;
        matched.push(`${c.scheme.toUpperCase()} ${c.code}`);
      }
    }
    if (score >= KEEP_AT && (!best || score > best.score)) best = { line_of_business: s.line_of_business, search: s.name, matched, score };
  }
  if (!best) return null;
  // TSI Canada's collections stay collections, whoever the buyer.
  if (canada) return best;
  // Collections for a hospital or an EMS service is healthcare revenue cycle work.
  const who = norm(`${n.buyer} ${n.title}`);
  if (best.line_of_business === "ARM" && HEALTH.some((w) => who.includes(norm(w)))) return { ...best, line_of_business: "HCRCM", search: "Healthcare collections" };
  if (best.line_of_business === "CXBPO" && HOSPITAL.some((w) => who.includes(norm(w)))) return { ...best, line_of_business: "HCRCM", search: "Healthcare contact center" };
  return best;
}
