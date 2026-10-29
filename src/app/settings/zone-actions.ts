"use server";

import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { PREF_COOKIES } from "@/components/shell/prefs";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { canRead, currentMe, superAdmin } from "@/lib/shell/me";
import { hasSiteAccess } from "@/lib/shell/site-gate";
import { saveTeamZone } from "@/lib/time/team-zone";
import { pickableZone, zoneLabel } from "@/lib/time/zone";
import type { ActionResult } from "./actions";

const TEAM = "team";

/**
 * D-164. A person's own time zone, for them alone, so a viewer sets theirs too: like getting
 * started (D-131) it never goes through `acting()` and changes nothing anyone else sees.
 * "team" clears it, so the person follows the team's zone again.
 */
export async function saveMyZoneAction(zone: string): Promise<ActionResult> {
  if (!(await canRead(hasSiteAccess((await headers()).get("authorization"))))) return { ok: false, message: "Sign in first." };
  const picked = zone === TEAM ? null : pickableZone(zone);
  if (zone !== TEAM && !picked) return { ok: false, message: "Choose a time zone from the list." };
  if (signInOn()) {
    const m = await currentMe();
    if (!m) return { ok: false, message: "Sign in first." };
    getDb().update(people).set({ time_zone: picked }).where(eq(people.person_id, m.personId)).run();
  } else {
    const jar = await cookies();
    if (picked) jar.set(PREF_COOKIES.zone, picked, { path: "/", maxAge: 31_536_000, sameSite: "lax" });
    else jar.delete(PREF_COOKIES.zone);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: picked ? `Times now show in ${zoneLabel(picked)} time.` : "Times now follow the team's zone." };
}

/** D-164. The team's zone: where times show for anyone who hasn't picked their own, and when "today" turns over. */
export async function saveTeamZoneAction(zone: string): Promise<ActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const db = getDb();
  // Who changed it and when stay on the setting, like the email owner (D-142).
  const saved = saveTeamZone(db, zone, gate.me.actorId);
  if (!saved.ok) return saved;
  revalidatePath("/", "layout");
  return { ok: true, message: `The team's times now show in ${zoneLabel(zone)} time.` };
}
