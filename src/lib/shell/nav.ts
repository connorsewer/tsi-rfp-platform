/**
 * The rail's places, the Library's pages and the words for each path segment, without the icons,
 * so server code (the palette) can read them. `components/shell/nav` adds the icons.
 */

export type RailCountKey = "today" | "rfps" | "intake" | "review" | "inbox";

export interface NavPlace {
  href: string;
  label: string;
  /** Which of the rail's icons it carries; `components/shell/nav` resolves it. */
  icon: "today" | "rfps" | "intake" | "library" | "people" | "insights" | "settings" | "help";
  count?: RailCountKey;
  /** Count shows in bold when it's the viewer's own work. */
  mine?: boolean;
  /** Paths that also mark this item active. */
  match?: (pathname: string, search: string) => boolean;
}

/**
 * IA.md Rail. Seven places, one word each. The Library's views
 * (entries, the review queue, answers from RFPs, Ask) are tabs on the Library itself;
 * People sits with the work because experts are daily work; Policy lives in Settings.
 */
export const NAV_PLACES: NavPlace[] = [
  { href: "/today", label: "Today", icon: "today", count: "today", mine: true },
  { href: "/rfps", label: "RFPs", icon: "rfps", count: "rfps" },
  { href: "/intake", label: "Intake", icon: "intake", count: "intake" },
  // The count is what waits under Library › From RFPs, as Intake counts its own.
  { href: "/content", label: "Library", icon: "library", count: "inbox", match: (p) => p.startsWith("/content") },
  { href: "/people", label: "People", icon: "people" },
  { href: "/insights", label: "Insights", icon: "insights" },
  {
    href: "/settings",
    label: "Settings",
    icon: "settings",
    // Every Settings view: Team, Policy, CRM, Agents, System.
    match: (p) => p === "/settings" || p.startsWith("/settings/") || p.startsWith("/policy"),
  },
];

/** The place a path belongs to, for its icon tile on the page title and the breadcrumb. Null inside an RFP and off the map. */
export function placeFor(pathname: string): NavPlace["icon"] | null {
  if (/^\/rfps\/[^/]+/.test(pathname)) return null;
  if (pathname === "/" || pathname === "/work") return "today";
  const place = NAV_PLACES.find((p) => (p.match ? p.match(pathname, "") : pathname === p.href || pathname.startsWith(`${p.href}/`)));
  if (place) return place.icon;
  // Help sits in the rail's footer, not among the places, and its crumb and title carry its icon as a place's do (D-449, X-31).
  return pathname === "/help" || pathname.startsWith("/help/") ? "help" : null;
}

/** The rail's two groups under the places, each shown only when it has a row. */
export const RAIL_GROUPS = { rfps: "Your RFPs", allRfps: "Live RFPs", conversations: "Conversations" } as const;

/** A dotted row's words, the Ask button's own. */
export const WAITING_WORDS = "something is waiting for you";

/** Library pages the palette can open by name, now that they are tabs rather than rail items. */
export const LIBRARY_PAGES: Array<{ href: string; label: string }> = [
  { href: "/content/review", label: "Library review queue" },
  { href: "/content/inbox", label: "Library › From RFPs" },
  { href: "/content/search", label: "Draft an answer from the library" },
];

export const SEGMENT_LABELS: Record<string, string> = {
  exhibits: "Exhibits",
  today: "Today",
  work: "Today",
  intake: "Intake",
  insights: "Insights",
  feedback: "Feedback",
  help: "Help",
  rfps: "RFPs",
  content: "Library",
  inbox: "From RFPs",
  settings: "Settings",
  people: "People",
  policy: "Policy",
  agents: "Agents",
  crm: "CRM",
  package: "Files",
  extraction: "Fields",
  requirements: "Requirements",
  decision: "Decision",
  plan: "Plan",
  drafting: "Answers",
  library: "Library used",
  registry: "Facts registry",
  proposal: "Proposal",
  matrix: "Compliance matrix",
  review: "Expert questions",
  export: "Submit",
  submission: "Checklist",
  debrief: "Debrief",
  timeline: "Activity",
  overview: "Overview",
};

/** Library pages whose segment means something else under an RFP ("review" is expert questions there). */
export const CONTENT_SEGMENT_LABELS: Record<string, string> = {
  review: "To review",
  owners: "Suggested owners",
  search: "Draft an answer",
  facts: "Facts",
  changes: "Changes from Word",
  compare: "Compare",
};
