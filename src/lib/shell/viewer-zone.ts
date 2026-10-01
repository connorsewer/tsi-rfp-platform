import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { cache } from "react";
import { PREF_COOKIES } from "@/components/shell/prefs";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { pickableZone, teamZone } from "@/lib/time/zone";
import { setRequestZone } from "@/lib/time/request-zone";
import { signInOn } from "./actor";
import { currentMe } from "./me";

/**
 * D-164. The zone this person picked for themselves, or null when they follow the team's. Signed
 * in, it is kept on their People row so it follows them; with sign-in off everyone is one person,
 * so it is kept in this browser instead. Server only, once per request.
 */
export const myZoneChoice = cache(async (): Promise<string | null> => {
  if (signInOn()) {
    const m = await currentMe();
    if (!m) return null;
    const row = getDb().select({ time_zone: people.time_zone }).from(people).where(eq(people.person_id, m.personId)).get();
    return pickableZone(row?.time_zone);
  }
  return pickableZone((await cookies()).get(PREF_COOKIES.zone)?.value);
});

/** The zone this request's times are shown in: the person's own pick, else the team's. */
export const viewerZone = cache(async (): Promise<string> => (await myZoneChoice()) ?? teamZone());

/**
 * First thing on every page (D-164): times the page formats on the server show in this person's
 * zone. A guard test (lib/time/viewer-times.test.ts) checks every page calls it.
 */
export async function showViewerTimes(): Promise<string> {
  const zone = await viewerZone();
  setRequestZone(zone);
  return zone;
}
