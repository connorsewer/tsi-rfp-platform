import { Briefcase, FileStack, Inbox, Library, Scale, Settings } from "lucide-react";

/** Navigation trimmed to the demo (screen catalog via WO-app-shell item 3). */
export const NAV_GROUPS = [
  {
    label: "Work",
    items: [
      { href: "/work", label: "Command center", icon: Briefcase },
      { href: "/intake", label: "Intake", icon: Inbox },
      { href: "/rfps", label: "RFPs", icon: FileStack },
    ],
  },
  {
    label: "Content",
    items: [{ href: "/content", label: "Library", icon: Library }],
  },
  {
    label: "Administration",
    items: [
      { href: "/settings", label: "Settings", icon: Settings },
      { href: "/policy", label: "Policy", icon: Scale },
    ],
  },
] as const;

export const SEGMENT_LABELS: Record<string, string> = {
  work: "Command center",
  intake: "Intake",
  rfps: "RFPs",
  content: "Library",
  settings: "Settings",
  policy: "Policy",
  package: "Package",
  extraction: "Extraction",
  requirements: "Requirements",
  decision: "Decision",
  plan: "Plan",
  drafting: "Drafting",
  review: "Review",
  export: "Export",
  submission: "Submission",
  timeline: "Timeline",
};
