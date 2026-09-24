import PeoplePage from "../settings/people/page";

/**
 * Audit P6: People lives at /people, its own place in the rail. The page itself stays in
 * settings/people (its owner edits it there); /settings/people redirects here (next.config.ts).
 */
export const metadata = { title: "People · TSI RFX" };
export const dynamic = "force-dynamic";

export default PeoplePage;
