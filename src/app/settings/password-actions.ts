"use server";

import { headers } from "next/headers";
import { changePassword } from "@/lib/auth/accounts";
import { setSessionCookie } from "@/lib/auth/session-cookie";
import { getDb } from "@/lib/domain/db";
import { signInOn } from "@/lib/shell/actor";
import { reader } from "@/lib/shell/me";
import { clientAddress, counters } from "@/lib/shell/request-guard";

/** G-07a. What the password form shows after a try. */
export interface PasswordState {
  ok: boolean;
  message: string | null;
}

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/**
 * G-07a. A signed-in person changes their own password, whatever their role. A wrong current
 * password counts toward the address lockout, as a wrong sign-in does (D-052).
 */
export async function changePasswordAction(_: PasswordState, fd: FormData): Promise<PasswordState> {
  if (!signInOn()) return { ok: false, message: "Sign-in is off, so there's no password to change." };
  const gate = await reader();
  if (!gate.ok) return { ok: false, message: gate.message };
  const address = clientAddress(await headers());
  if (counters.failedSignIns.blocked(address)) return { ok: false, message: "Too many wrong passwords. Wait a few minutes, then try again." };
  const next = text(fd, "password");
  if (next !== text(fd, "confirm")) return { ok: false, message: "The two new passwords don't match." };
  const r = changePassword(getDb(), { person_id: gate.me.personId, current: text(fd, "current"), next });
  if (!r.ok || !r.session) {
    if (r.message.startsWith("Your current password")) counters.failedSignIns.hit(address);
    return { ok: false, message: r.message };
  }
  await setSessionCookie(r.session);
  return { ok: true, message: r.message };
}
