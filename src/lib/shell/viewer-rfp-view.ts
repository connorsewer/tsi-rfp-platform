import { cookies } from "next/headers";
import { cache } from "react";
import type { RfpView } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { rfpViewOf, rfpViewOfPerson } from "@/lib/rfp/rfp-view";
import { PREF_COOKIES } from "@/lib/shell/prefs";
import { signInOn } from "./actor";
import { currentMe } from "./me";

/**
 * D-516. Lite or Full, this person's own choice. Like the time zone (viewer-zone.ts): signed in, it is
 * kept on their People row so it follows them; with sign-in off it is kept in this browser. Server only,
 * once per request. Only the RFP frame, its landing, the shell state (for the breadcrumb) and Settings read
 * it, never a page (lite-guard.test.ts), so Lite changes the RFP bar, the crumb and where an RFP opens.
 */
export const myRfpViewChoice = cache(async (): Promise<RfpView> => {
  if (signInOn()) {
    const m = await currentMe();
    return m ? rfpViewOfPerson(getDb(), m.personId) : "full";
  }
  return rfpViewOf((await cookies()).get(PREF_COOKIES.rfpView)?.value);
});
