import { RFP_VIEWS, STAGES } from "@/components/rfp/stages";
import { LIBRARY_PAGES, NAV_GROUPS, SEGMENT_LABELS } from "@/components/shell/nav";
import { TOUR_START } from "@/lib/tour/steps";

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
  const pages = [...NAV_GROUPS.flatMap((g) => g.items), ...LIBRARY_PAGES].map((i): PaletteEntry => ({ id: `go:${i.href}`, label: i.label, href: i.href }));
  // The Settings views besides Team (settings-nav.tsx SETTINGS_VIEWS), so "zoho" and "agents" find a page (audit 2 SH-21).
  const settings = [
    { href: "/policy", label: "Policy" },
    { href: "/settings/agents", label: "Agents" },
    { href: "/settings/zoho", label: "Zoho import" },
    { href: "/settings/system", label: "System: models, keys, spend" },
  ].map((i): PaletteEntry => ({ id: `go:${i.href}`, label: i.label, detail: "Settings", href: i.href }));
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  const stages = rfpId
    ? [
        ...STAGES.map((s) => ({ id: `go:stage:${s.key}`, label: s.label, detail: "This RFP", href: `/rfps/${rfpId}/${s.sub[0].path}` })),
        { id: "go:stage:rfp", label: "The RFP", detail: "This RFP · files, fields, requirements", href: `/rfps/${rfpId}/decision?rfp=1` },
        ...RFP_VIEWS.map((v) => ({ id: `go:rfp:${v.path}`, label: v.label, detail: "The RFP", href: `/rfps/${rfpId}/${v.path}` })),
        { id: "go:stage:timeline", label: SEGMENT_LABELS.timeline, detail: "This RFP", href: `/rfps/${rfpId}/timeline` },
        { id: "go:stage:review", label: SEGMENT_LABELS.review, detail: "This RFP", href: `/rfps/${rfpId}/review` },
        { id: "go:stage:registry", label: SEGMENT_LABELS.registry, detail: "This RFP", href: `/rfps/${rfpId}/drafting/registry` },
      ]
    : [];
  return [...stages, ...pages, ...settings, { id: "go:tour", label: "Take the tour", detail: "Two minutes through one RFP", href: TOUR_START }];
}

/** Case-insensitive match on every word of the query, for the client-side groups. */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
