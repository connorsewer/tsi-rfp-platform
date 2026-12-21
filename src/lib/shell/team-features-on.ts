import { policy } from "@/config/policy";
import { shownHref } from "@/lib/shell/team-features";

/** D-619. Whether the team features show: env TEAM_FEATURES=on, or the workspace policy value. */
export const teamFeaturesOn = () => process.env.TEAM_FEATURES?.trim() === "on" || policy.workspace.team_features.value;

export const shownNow = (href: string | null): string | null => shownHref(href, teamFeaturesOn());
