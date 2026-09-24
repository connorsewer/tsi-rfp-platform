import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

/**
 * Super-admin edits (People, RFP details, closing an RFP) until per-person sign-in lands.
 * Everyone shares SITE_PASSWORD and every write is attributed to the demo actor, so the app
 * can't tell who is an admin. A second password, ADMIN_PASSWORD, unlocks these edits in one
 * browser for ADMIN_HOURS. Off unless the variable is set, so a laptop copy runs as before.
 * With sign-in, `isAdmin` becomes "the signed-in person is a super admin" and nothing else moves.
 */
export const ADMIN_COOKIE = "rfx_admin";
export const ADMIN_HOURS = 12;

export interface AdminRefusal {
  ok: false;
  message: string;
  /** Tells the client to ask for the admin password and try again. */
  admin: true;
}

export const adminGateOn = (password = process.env.ADMIN_PASSWORD) => Boolean(password);

/** What the cookie holds: a digest of the password, so the password itself never sits in the browser. */
export function adminToken(password: string): string {
  return createHash("sha256").update(`rfx-admin:${password.normalize("NFC")}`).digest("hex");
}

export function tokenMatches(token: string | undefined, password = process.env.ADMIN_PASSWORD): boolean {
  if (!password) return true;
  if (!token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(adminToken(password));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function passwordMatches(given: string, password = process.env.ADMIN_PASSWORD): boolean {
  if (!password) return true;
  return tokenMatches(adminToken(given), password);
}

export async function isAdmin(): Promise<boolean> {
  if (!adminGateOn()) return true;
  return tokenMatches((await cookies()).get(ADMIN_COOKIE)?.value);
}

/** Null when the edit may go ahead; otherwise the refusal the action returns as is. */
export async function adminRefusal(): Promise<AdminRefusal | null> {
  return (await isAdmin()) ? null : { ok: false, message: "Only a super admin can make this change.", admin: true };
}
