import type { AskItem, ItemKind } from "./items";

// R2: kept apart from items.ts so the panel can link a tray chip to its record without importing the tools.

const enc = encodeURIComponent;

/** The page each kind is read on, and the one its tray chip opens. */
export function itemPath(item: AskItem): string {
  if (item.kind === "rfp") return `/rfps/${enc(item.id)}`;
  if (item.kind === "library") return `/content/${enc(item.id)}`;
  const rfp = enc(item.rfp_id ?? "");
  if (item.kind === "finding") return `/rfps/${rfp}/overview`;
  return item.kind === "question" ? `/rfps/${rfp}/drafting?requirement=${enc(item.id)}` : `/rfps/${rfp}/plan`;
}

/** That page's name, its view's title (a test holds them together), for a chip's link to say where it opens. */
export const ITEM_PAGE: Record<ItemKind, string> = {
  rfp: "The RFP",
  task: "Plan & assign",
  milestone: "Plan & assign",
  question: "Answers",
  library: "Library entry",
  finding: "Overview",
};

/** The kinds whose page marks the record's row (`data-row`), so following the chip lands on it. */
export const LANDS_ON_ROW: ReadonlySet<ItemKind> = new Set(["task", "milestone"]);
