import { BookOpen, ChartColumn, Inbox, Layers, ListChecks, Settings, Users, type LucideIcon } from "./icons";
import { NAV_PLACES, type NavPlace } from "@/lib/shell/nav";

export { CONTENT_SEGMENT_LABELS, LIBRARY_PAGES, SEGMENT_LABELS, type RailCountKey } from "@/lib/shell/nav";

export interface NavItem extends Omit<NavPlace, "icon"> {
  icon: LucideIcon;
}

const ICONS: Record<NavPlace["icon"], LucideIcon> = {
  today: ListChecks,
  rfps: Layers,
  intake: Inbox,
  library: BookOpen,
  people: Users,
  insights: ChartColumn,
  settings: Settings,
};

/** The rail's places (`lib/shell/nav`) with their icons. */
export const NAV_GROUPS: Array<{ label: string | null; items: NavItem[] }> = [
  { label: null, items: NAV_PLACES.map((place) => ({ ...place, icon: ICONS[place.icon] })) },
];
