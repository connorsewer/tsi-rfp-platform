import { BookOpen, ChartColumn, Inbox, Layers, ListChecks, Settings, Users, type LucideIcon } from "./icons";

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

/**
 * IA.md Rail. Flow review FX-07: seven places, one word each. The Library's views
 * (entries, the review queue, answers from RFPs, Ask) are tabs on the Library itself;
 * People sits with the work because experts are daily work; Policy lives in Settings.
 */
export const NAV_GROUPS: Array<{ label: string | null; items: NavItem[] }> = [
  {
    label: null,
    items: [
      { href: "/today", label: "Today", icon: ListChecks, count: "today", mine: true },
      { href: "/rfps", label: "RFPs", icon: Layers, count: "rfps" },
      { href: "/intake", label: "Intake", icon: Inbox, count: "intake" },
      // Audit A5-21: the count is what waits under Library › From RFPs, as Intake counts its own.
      { href: "/content", label: "Library", icon: BookOpen, count: "inbox", match: (p) => p.startsWith("/content") },
      { href: "/people", label: "People", icon: Users },
      { href: "/insights", label: "Insights", icon: ChartColumn },
      {
        href: "/settings",
        label: "Settings",
        icon: Settings,
        // Every Settings view: Team, Policy, CRM, Agents, System.
        match: (p) => p === "/settings" || p.startsWith("/settings/") || p.startsWith("/policy"),
      },
    ],
  },
];

/** Library pages the palette can open by name, now that they are tabs rather than rail items. */
export const LIBRARY_PAGES: Array<{ href: string; label: string }> = [
  { href: "/content/review", label: "Library review queue" },
  { href: "/content/inbox", label: "Library › From RFPs" },
  { href: "/content/search", label: "Draft an answer from the library" },
];

export const SEGMENT_LABELS: Record<string, string> = {
  today: "Today",
  work: "Today",
  intake: "Intake",
  insights: "Insights",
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
  review: "Expert questions",
  export: "Submit",
  submission: "Checklist",
  debrief: "Debrief",
  timeline: "Activity",
};

/** Library pages whose segment means something else under an RFP ("review" is expert questions there). */
export const CONTENT_SEGMENT_LABELS: Record<string, string> = {
  review: "To review",
  owners: "Suggested owners",
  search: "Draft an answer",
  changes: "Changes from Word",
  compare: "Compare",
};
