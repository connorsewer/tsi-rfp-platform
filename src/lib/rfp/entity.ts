import { ENTITY, LINE_OF_BUSINESS, type Entity, type LineOfBusiness } from "@/lib/domain/enums";

/**
 * D-041. The CRM keeps the bidding entity apart from the line of business, so the app does too.
 * TSI Canada is an entity, not a line of business: a new RFP picks its line from the rest.
 * `TSI_CANADA` stays in LINE_OF_BUSINESS for library tags and older rows.
 */
export const RFP_LINES: readonly LineOfBusiness[] = LINE_OF_BUSINESS.filter((l) => l !== "TSI_CANADA");

const ENTITY_OF_LINE: Partial<Record<LineOfBusiness, Entity>> = {
  TSI_CANADA: "TSI_CANADA",
  DEBTNEXT: "DEBTNEXT",
  VETVANTAGE: "VETVANTAGE",
  LOAN_SERVICING: "UAS",
};

/** The entity a line of business implies. TSI when nothing narrower does. */
export function entityForLine(lob: string | null | undefined): Entity {
  return ENTITY_OF_LINE[lob as LineOfBusiness] ?? "TSI";
}

/** A suggested line split into the two fields: a TSI Canada read becomes the entity and leaves the line to pick. */
export function splitSuggestedLine(lob: string | null | undefined): { entity: Entity; lob: string } {
  return { entity: entityForLine(lob), lob: lob && lob !== "TSI_CANADA" ? lob : "" };
}

export const isEntity = (v: string): v is Entity => (ENTITY as readonly string[]).includes(v);

/** The name each TSI company goes by in a response. */
export const COMPANY: Record<Entity, string> = { TSI: "TSI (Transworld Systems Inc.)", TSI_CANADA: "TSI Canada", DEBTNEXT: "DebtNext", UAS: "UAS", VETVANTAGE: "VetVantage" };
export const TSI_COMPANIES = Object.values(COMPANY);

/** D-202. The TSI companies that bid under their own brand and sell something other than TSI's services. */
export const BRANDED: ReadonlySet<Entity> = new Set<Entity>(["DEBTNEXT", "VETVANTAGE"]);

/**
 * D-202. The company that bids. The entity, except that an RFP left on TSI whose line is DebtNext or
 * VetVantage bids as that company: the CRM's entity is often left at its default.
 */
export function biddingEntity(entity: string | null | undefined, lob: string | null | undefined): Entity {
  const own = entity && isEntity(entity) ? entity : "TSI";
  if (own !== "TSI") return own;
  const byLine = entityForLine(lob);
  return BRANDED.has(byLine) ? byLine : own;
}

/**
 * The sister companies whose own material stays out of another company's bid: the library tag each carries, and the names it goes by.
 */
const SISTERS: ReadonlyArray<{ entity: Entity; tag: LineOfBusiness; name: RegExp }> = [
  { entity: "TSI_CANADA", tag: "TSI_CANADA", name: /\bTSI[- ]Canada\b|\bTransworld Systems Canada\b/i },
  { entity: "DEBTNEXT", tag: "DEBTNEXT", name: /\bDebt ?Next\b/i },
  { entity: "VETVANTAGE", tag: "VETVANTAGE", name: /\bVet ?Vantage\b/i },
];

/** The sisters that aren't the bidder: neither its entity nor its line. */
const otherSisters = (entity: string | null | undefined, lob: string | null | undefined) => SISTERS.filter((s) => s.entity !== entity && s.tag !== lob);

/** Library tags that belong to another TSI company than the one bidding. Retrieval leaves those entries out. */
export const otherCompanyTags = (entity: string | null | undefined, lob: string | null | undefined): LineOfBusiness[] => otherSisters(entity, lob).map((s) => s.tag);

/** The first other TSI company the text names, for the drafter to keep its specifics out. Null when none. */
export function otherCompanyNamed(text: string, entity: string | null | undefined, lob: string | null | undefined): string | null {
  const hit = otherSisters(entity, lob).find((s) => s.name.test(text));
  return hit ? COMPANY[hit.entity] : null;
}
