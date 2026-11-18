"use server";

import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { RFP_VIEW, type RfpView } from "@/lib/domain/enums";
import { PREF_COOKIES } from "@/lib/shell/prefs";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { canRead, currentMe } from "@/lib/shell/me";
import { hasSiteAccess } from "@/lib/shell/site-gate";
import type { ActionResult } from "./actions";

/**
 * D-516. Lite or Full, for this person alone. Like their time zone (D-164) it never goes through
 * `acting()`, so a viewer sets theirs too, and it changes nothing anyone else sees. Its way back is
 * choosing the other one. Full is stored as null, the default.
 */
export async function saveMyRfpViewAction(view: RfpView): Promise<ActionResult> {
  if (!(await canRead(hasSiteAccess((await headers()).get("authorization"))))) return { ok: false, message: "Sign in first." };
  if (!RFP_VIEW.includes(view)) return { ok: false, message: "Choose Lite or Full." };
  if (signInOn()) {
    const m = await currentMe();
    if (!m) return { ok: false, message: "Sign in first." };
    getDb().update(people).set({ rfp_view: view === "lite" ? "lite" : null }).where(eq(people.person_id, m.personId)).run();
  } else {
    const jar = await cookies();
    if (view === "lite") jar.set(PREF_COOKIES.rfpView, "lite", { path: "/", maxAge: 31_536_000, sameSite: "lax" });
    else jar.delete(PREF_COOKIES.rfpView);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: view === "lite" ? "RFPs now open in Lite." : "RFPs now open in Full." };
}
