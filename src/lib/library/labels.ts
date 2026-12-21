import { label } from "@/lib/rfp/labels";
import { encode } from "@/lib/tsi/governance-map";
import { NONE, SENT_BEFORE, type FacetKey } from "@/lib/library/facets";
import { CLEANUP_LABELS, type CleanupFlag } from "@/lib/library/cleanup";
import { cleanupListLabel } from "@/lib/library/cleanup-lists";
import { SHELF_LABELS, isShelf } from "@/lib/library/shelves";

/** Words for library enum values (content-home.md prototype). Short topic names fit a 118 px column. */
const TOPIC: Record<string, string> = {
  service_and_solution: "Service and solution",
  company_information: "Company info",
  information_security: "Info security",
  reporting_and_analytics: "Reporting",
  attachments_and_certifications: "Certifications",
  human_resources: "HR",
};

const ORIGIN: Record<string, string> = {
  responsive_export: "Responsive export",
  library_doc: "Library document",
  kb_wiki: "Knowledge base",
  facts_registry: "Facts registry",
  document_library: "Added in the app",
  manual: "Written in the app",
  rfp_answer: "Approved RFP answer",
  sme_answer: "Expert answer",
};

export function shelfLabel(value: string): string {
  return isShelf(value) ? SHELF_LABELS[value] : label(value);
}

export function topicLabel(value: string): string {
  return value === NONE ? "No topic" : (TOPIC[value] ?? label(value));
}

/** The OTHER line of business is TSI as a company (Nikki, 19 Oct), so the library calls it Company-wide. An RFP's own line of business keeps "Other" (rfp/labels.ts). */
export function lobLabel(value: string): string {
  if (value === NONE) return "No LOB";
  return value === "OTHER" ? "Company-wide" : label(value);
}

export function originLabel(value: string): string {
  return ORIGIN[value] ?? label(value);
}

export function typeLabel(value: string): string {
  return label(value);
}

export function trustLabel(value: string): string {
  return encode("trust", value).label;
}

export const FACET_TITLES: Record<FacetKey, string> = {
  list: "Cleanup for",
  shelf: "Shelf",
  trust: "Trust",
  sent: "Evidence",
  cleanup: "Cleanup",
  lob: "Line of business",
  topic: "Topic",
  owner: "Expert",
  type: "Type",
  origin: "Origin",
  bid: "Bid",
  added: "Added from bid",
};

/** What a facet value's id stands for: a person's name (Expert), a bid's name (D-616). */
export interface FacetNames {
  people?: Record<string, string>;
  bids?: Record<string, string>;
}

/** `names` reads an owner's person id as their name, and a bid's id as its name. */
export function facetLabel(key: FacetKey, value: string, names?: FacetNames): string {
  switch (key) {
    case "list":
      return cleanupListLabel(value);
    case "shelf":
      return shelfLabel(value);
    case "trust":
      return trustLabel(value);
    case "sent":
      return value === SENT_BEFORE ? "Sent before" : label(value);
    case "cleanup":
      return CLEANUP_LABELS[value as CleanupFlag] ?? label(value);
    case "lob":
      return lobLabel(value);
    case "topic":
      return topicLabel(value);
    case "owner":
      return value === NONE ? "No expert" : (names?.people?.[value] ?? value);
    case "type":
      return typeLabel(value);
    case "origin":
      return originLabel(value);
    case "bid":
    case "added":
      return names?.bids?.[value] ?? "A bid no longer listed";
  }
}

/** "All LOBs" past three, per content-home.md. */
export function lobText(lobs: string[]): string {
  if (lobs.length === 0) return "No LOB";
  if (lobs.length > 3) return "All LOBs";
  return lobs.map(lobLabel).join(", ");
}

const SHORT_DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };
const LONG_DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" };

/** "Sep 21" this year, "Sep 21, 2025" otherwise. Null stays null so callers say what's missing. */
export function shortDate(iso: string | null | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", d.getUTCFullYear() === now.getUTCFullYear() ? SHORT_DATE : LONG_DATE);
}

/** 12450 reads "12,450" (en-US). */
export { groupedNumber as fmt } from "@/lib/format/count";

/** Each line of business in words, for a model reading tags it can't expand (also the drafter's client.segment, D-247). */
export const LOB_WORDS: Record<string, string> = {
  ARM: "accounts receivable management, third-party and first-party collections",
  HCRCM: "healthcare revenue cycle management",
  CXBPO: "call center, customer experience and business process outsourcing",
  DEBTNEXT: "DebtNext software platform",
  LOAN_SERVICING: "loan servicing (UAS)",
  VETVANTAGE: "VetVantage, veterans and government programs",
  TSI_CANADA: "TSI Canada",
  OTHER: "TSI as a company, not one line of business",
};

/** `mustAlsoReview`'s names said as the teams they are, so "Info security" never reads as the topic of that name. */
export const reviewTeams = (names: string[]) => names.map((n) => `${n} team`);
