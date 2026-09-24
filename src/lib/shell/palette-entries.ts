import { STAGES } from "@/components/rfp/stages";
import { LIBRARY_PAGES, NAV_GROUPS, SEGMENT_LABELS } from "@/components/shell/nav";

/** The client-side half of ⌘K (WO-UI-20): pure, so the palette can import it without the db. */

export interface PaletteEntry {
  id: string;
  label: string;
  /** A second line or trailing detail: issuer, requirement label, trust. */
  detail?: string;
  href: string;
}


/** Rail pages, plus the current RFP's stages when the path is inside one. */
export function goToEntries(pathname: string): PaletteEntry[] {
  const pages = [...NAV_GROUPS.flatMap((g) => g.items), ...LIBRARY_PAGES, { href: "/policy", label: "Policy" }].map((i) => ({ id: `go:${i.href}`, label: i.label, href: i.href }));
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  const stages = rfpId
    ? [
        ...STAGES.map((s) => ({ id: `go:stage:${s.key}`, label: s.label, detail: "This RFP", href: `/rfps/${rfpId}/${s.sub[0].path}` })),
        { id: "go:stage:package", label: SEGMENT_LABELS.package, detail: "This RFP", href: `/rfps/${rfpId}/package` },
        { id: "go:stage:timeline", label: SEGMENT_LABELS.timeline, detail: "This RFP", href: `/rfps/${rfpId}/timeline` },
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
