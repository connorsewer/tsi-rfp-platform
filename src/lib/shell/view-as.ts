import { cookies } from "next/headers";
import type { Role } from "@/lib/auth/accounts";
import { PREF_COOKIES } from "./prefs";
import { signInOn } from "./actor";

/**
 * "See as writer" (Nikki, 14 Oct). A super admin can look at the app the way a writer sees it: where an RFP
 * opens, what reads as background, which controls show. It is a view preference in a cookie and is read only
 * for a real super admin, signed in. It never reaches an act's gate (`writer()`, `superAdmin()`, `acting()`
 * read the real role), so it widens nothing and narrows nothing.
 */
export const VIEW_AS_WRITER = "writer";

export async function viewingAsWriter(realRole: Role | undefined): Promise<boolean> {
  if (realRole !== "super_admin" || !signInOn()) return false;
  return (await cookies()).get(PREF_COOKIES.viewAs)?.value === VIEW_AS_WRITER;
}
