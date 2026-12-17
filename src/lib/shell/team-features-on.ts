import { policy } from "@/config/policy";
import { shownHref } from "@/lib/shell/team-features";

/** D-619. Whether the team features show: env TEAM_FEATURES=on, or the workspace policy value. */
export const teamFeaturesOn = () => process.env.TEAM_FEATURES?.trim() === "on" || policy.workspace.team_features.value;

/** D-636. On the server: `href` while its page shows, else null, so a page drops a link's words with the link (`ui/link.tsx` drops the link itself). */
export const shownNow = (href: string | null): string | null => shownHref(href, teamFeaturesOn());
