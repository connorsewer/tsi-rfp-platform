import { NAV_GROUPS, SEGMENT_LABELS } from "@/components/shell/nav";

/** The client-side half of ⌘K (WO-UI-20): pure, so the palette can import it without the db. */

export interface PaletteEntry {
  id: string;
  label: string;
  /** A second line or trailing detail: issuer, requirement label, trust. */
  detail?: string;
  href: string;
}

/** The five RFP stages in stage-bar order, on the Wave 1 routes. */
const RFP_STAGES = ["package", "decision", "drafting", "export", "timeline"] as const;

/** Rail pages, plus the current RFP's stages when the path is inside one. */
export function goToEntries(pathname: string): PaletteEntry[] {
  const pages = NAV_GROUPS.flatMap((g) => g.items).map((i) => ({ id: `go:${i.href}`, label: i.label === "Review" ? "Library review queue" : i.label === "Inbox" ? "Library inbox" : i.label, href: i.href }));
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  const stages = rfpId
    ? [
        ...RFP_STAGES.map((s) => ({ id: `go:stage:${s}`, label: SEGMENT_LABELS[s], detail: "This RFP", href: `/rfps/${rfpId}/${s}` })),
        { id: "go:stage:review", label: SEGMENT_LABELS.review, detail: "This RFP", href: `/rfps/${rfpId}/review` },
        { id: "go:stage:registry", label: SEGMENT_LABELS.registry, detail: "This RFP", href: `/rfps/${rfpId}/drafting/registry` },
      ]
    : [];
  return [...stages, ...pages];
}

/** Case-insensitive match on every word of the query, for the client-side groups. */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
