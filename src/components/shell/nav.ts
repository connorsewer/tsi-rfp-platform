import { BookOpen, ChartColumn, CircleDashed, FileInput, Inbox, Layers, ListChecks, Scale, Settings, type LucideIcon } from "./icons";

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
      { href: "/content", label: "Library", icon: BookOpen, match: (p) => p.startsWith("/content") && !p.startsWith("/content/inbox") && !p.startsWith("/content/review") },
      // D-049: the review page, sent-back entries first and then the first review.
      { href: "/content/review", label: "Review", icon: CircleDashed, count: "review", match: (p) => p.startsWith("/content/review") },
      { href: "/content/inbox", label: "Inbox", icon: FileInput, count: "inbox" },
    ],
  },
  {
    label: "Admin",
    items: [
      { href: "/settings", label: "Settings", icon: Settings },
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
  policy: "Policy",
  package: "Package",
  extraction: "Fields",
  requirements: "Requirements",
  decision: "Decide",
  plan: "Plan",
  drafting: "Write",
  registry: "Facts registry",
  review: "SME questions",
  export: "Submit",
  submission: "Checklist",
  debrief: "Debrief",
  timeline: "Activity",
};
