import { BookOpen, ChartColumn, CircleDashed, FileInput, Inbox, Layers, ListChecks, MessageSquareText, Scale, Settings, Users, type LucideIcon } from "./icons";

export type RailCountKey = "today" | "rfps" | "intake" | "review" | "inbox";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  count?: RailCountKey;
  /** Count shows in bold when it's the viewer's own work. */
  mine?: boolean;
  /** Paths that also mark this item active. */
  match?: (pathname: string, search: string) => boolean;
}

/** IA.md Rail. */
export const NAV_GROUPS: Array<{ label: string | null; items: NavItem[] }> = [
  {
    label: null,
    items: [
      { href: "/today", label: "Today", icon: ListChecks, count: "today", mine: true },
      { href: "/rfps", label: "RFPs", icon: Layers, count: "rfps" },
      { href: "/intake", label: "Intake", icon: Inbox, count: "intake" },
      { href: "/insights", label: "Insights", icon: ChartColumn },
    ],
  },
  {
    label: "Library",
    items: [
      // Audit T-10: the group is Library, so the item names what it opens.
      { href: "/content", label: "All entries", icon: BookOpen, match: (p) => p.startsWith("/content") && !p.startsWith("/content/inbox") && !p.startsWith("/content/review") && !p.startsWith("/content/search") },
      // Audit A-01: ask the library a question in the buyer's words.
      { href: "/content/search", label: "Search and ask", icon: MessageSquareText },
      // D-049: the review page, sent-back entries first and then the first review.
      { href: "/content/review", label: "Review", icon: CircleDashed, count: "review", match: (p) => p.startsWith("/content/review") },
      { href: "/content/inbox", label: "Inbox", icon: FileInput, count: "inbox" },
    ],
  },
  {
    label: "Admin",
    items: [
      // Audit T-10: the SME directory, so someone can be marked away ahead of time.
      { href: "/settings/people", label: "People", icon: Users },
      { href: "/settings", label: "Settings", icon: Settings, match: (p) => p === "/settings" },
      { href: "/policy", label: "Policy", icon: Scale },
    ],
  },
];

export const SEGMENT_LABELS: Record<string, string> = {
  today: "Today",
  work: "Today",
  intake: "Intake",
  insights: "Insights",
  rfps: "RFPs",
  content: "Library",
  inbox: "Inbox",
  settings: "Settings",
  people: "People",
  policy: "Policy",
  package: "Package",
  extraction: "Fields",
  requirements: "Requirements",
  decision: "Decide",
  plan: "Plan",
  drafting: "Write",
  library: "Library used",
  registry: "Facts registry",
  review: "SME questions",
  export: "Submit",
  submission: "Checklist",
  debrief: "Debrief",
  timeline: "Activity",
};

/** Library pages whose segment means something else under an RFP ("review" is SME questions there). */
export const CONTENT_SEGMENT_LABELS: Record<string, string> = {
  review: "Review",
  owners: "Suggested owners",
  search: "Search and ask",
  changes: "Changes from Word",
  compare: "Compare",
};
