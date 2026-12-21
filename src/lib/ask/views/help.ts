import { atLeast } from "@/lib/tour/how";
import { helpGroups, helpTopics } from "@/lib/tour/help";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { whatsNewFor } from "@/lib/tour/whats-new";
import { defineView } from "../view";

/**
 * Help (D-345): the "How do I…" topics the person's role can do, by group, and What is new, the dated
 * list of changes since Oct 19, newest first. The same files app_help reads, so the page and Ask agree.
 */
export const helpView = defineView({
  route: "/help",
  title: "Help",
  roleShaped: true,
  read: ({ principal }) => ({
    what_is_new: whatsNewFor(principal.role).map((l) => ({ date: l.date, place: l.place, change: l.text })),
    how_do_i: helpGroups(helpTopics(teamFeaturesOn()).filter((t) => atLeast(principal.role, t.who)), teamFeaturesOn()).map((g) => ({ group: g.name, topics: g.topics.map((t) => `How do I ${t.q}?`) })),
    note: "Each topic's answer and steps come from app_help.",
  }),
});
