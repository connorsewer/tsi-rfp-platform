import PeoplePage from "../settings/people/page";

/**
 * People lives at /people, its own place in the rail. The page itself stays in
 * settings/people (its owner edits it there); /settings/people redirects here (next.config.ts).
 */
export const metadata = { title: "People · Signet" };
export const dynamic = "force-dynamic";

export default PeoplePage;
