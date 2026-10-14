import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import type { LineOfBusiness } from "@/lib/domain/enums";
import { BRANDED, COMPANY, biddingEntity, otherCompanyTags } from "@/lib/rfp/entity";
import { label } from "@/lib/rfp/labels";
import { neutralSharedCount } from "@/lib/library/company-scope";

/** Lines of business whose library answers also serve this one. OTHER, the cross-LOB library, always does. */
const ADJACENT_LOB: Partial<Record<LineOfBusiness, LineOfBusiness[]>> = {
  TSI_CANADA: ["ARM"],
};

/** D-041: an entity that is also a library tag (TSI Canada, DebtNext, VetVantage) brings its own answers in. */
const ENTITY_TAG: Record<string, LineOfBusiness> = { TSI_CANADA: "TSI_CANADA", DEBTNEXT: "DEBTNEXT", VETVANTAGE: "VETVANTAGE" };

export const lobFilter = (lob: string, entity?: string | null): LineOfBusiness[] => {
  const tag = entity ? ENTITY_TAG[entity] : undefined;
  return [...new Set<LineOfBusiness>([lob as LineOfBusiness, ...(tag ? [tag] : []), ...(ADJACENT_LOB[lob as LineOfBusiness] ?? []), "OTHER"])];
};

export interface LibraryScope {
  /** The company that bids (rfp/entity.ts `biddingEntity`). */
  bidder: keyof typeof COMPANY;
  lob: LineOfBusiness[];
  excludeLob: LineOfBusiness[];
  /** D-202: a DebtNext or VetVantage bid reads a shared entry only once it is read as company-neutral. */
  sharedIfNeutral: boolean;
}

/** What one RFP's drafts and its library read may use. Drafting and the coverage read share it. */
export function libraryScope(rfp: { entity: string | null; line_of_business: string }): LibraryScope {
  const bidder = biddingEntity(rfp.entity, rfp.line_of_business);
  return {
    bidder,
    lob: lobFilter(rfp.line_of_business, bidder),
    excludeLob: otherCompanyTags(bidder, rfp.line_of_business),
    sharedIfNeutral: BRANDED.has(bidder),
  };
}

/**
 * The quiet line under Draft all on a DebtNext or VetVantage bid, "Drafts from DebtNext and
 * shared entries.". Null on a TSI bid, where the whole library is in scope. Shared entries are named
 * only once some are read as neutral.
 */
export function libraryScopeLine(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ entity: rfp_opportunities.entity, line_of_business: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const scope = libraryScope(rfp);
  if (!scope.sharedIfNeutral) return null;
  const own = scope.lob.filter((l) => l !== "OTHER").map((l) => (l === scope.bidder ? COMPANY[scope.bidder] : label(l)));
  const names = [...new Set(own)];
  const shared = neutralSharedCount(db) > 0;
  const list = shared ? [...names, "shared"] : names;
  const joined = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0];
  return `Drafts from ${joined} entries${shared ? "" : " only"}.`;
}
