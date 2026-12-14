/** D-619. The features the team does not use, hidden while `workspace.team_features` is off. Pages only: files served under them stay reachable. */
export const TEAM_RFP_PAGES: ReadonlySet<string> = new Set(["decision", "decision/summary", "plan", "qa", "review", "review/final-qa", "submission", "submission/debrief"]);

export const TEAM_PLACES: ReadonlySet<string> = new Set(["/insights"]);

export const RFP_INSTEAD = "drafting/document";
const PLACE_INSTEAD = "/today";

export const isTeamView = (path: string) => TEAM_RFP_PAGES.has(path.split("?")[0]);

export const isTeamPlace = (href: string) => TEAM_PLACES.has(href.split("?")[0]);

/** The page to open instead of `pathname`, or null when it is shown. */
export function teamPageInstead(pathname: string, team: boolean): string | null {
  if (team) return null;
  if (isTeamPlace(pathname)) return PLACE_INSTEAD;
  const rfp = /^\/rfps\/([^/]+)\/(.+?)\/?$/.exec(pathname);
  return rfp && isTeamView(rfp[2]) ? `/rfps/${rfp[1]}/${RFP_INSTEAD}` : null;
}
