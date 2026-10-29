"use server";

import { cookies, headers } from "next/headers";
import { ADMIN_COOKIE, ADMIN_HOURS, adminGateOn, adminToken, passwordMatches } from "@/lib/shell/admin-gate";
import { clientAddress, counters } from "@/lib/shell/request-guard";

/** Unlocks super-admin edits in this browser (src/lib/shell/admin-gate.ts). Wrong guesses share the sign-in limit. */
export async function unlockAdmin(password: string): Promise<{ ok: boolean; message: string }> {
  if (!adminGateOn()) return { ok: true, message: "Admin edits are open." };
  const address = clientAddress(await headers());
  if (counters.failedSignIns.blocked(address)) return { ok: false, message: "Too many wrong passwords. Wait a few minutes, then try again." };
  if (!passwordMatches(password)) {
    counters.failedSignIns.hit(address);
    return { ok: false, message: "That is not the admin password." };
  }
  (await cookies()).set(ADMIN_COOKIE, adminToken(process.env.ADMIN_PASSWORD ?? ""), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_HOURS * 3600,
  });
  return { ok: true, message: `Admin edits unlocked in this browser for ${ADMIN_HOURS} hours.` };
}
