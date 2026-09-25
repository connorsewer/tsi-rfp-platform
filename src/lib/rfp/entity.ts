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

/** The entity a line of business implies. TSI when nothing narrower does. Pure. */
export function entityForLine(lob: string | null | undefined): Entity {
  return ENTITY_OF_LINE[lob as LineOfBusiness] ?? "TSI";
}

/** A suggested line split into the two fields: a TSI Canada read becomes the entity and leaves the line to pick. */
export function splitSuggestedLine(lob: string | null | undefined): { entity: Entity; lob: string } {
  return { entity: entityForLine(lob), lob: lob && lob !== "TSI_CANADA" ? lob : "" };
}

export const isEntity = (v: string): v is Entity => (ENTITY as readonly string[]).includes(v);
