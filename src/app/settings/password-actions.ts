"use server";

import { headers } from "next/headers";
import { changePassword } from "@/lib/auth/accounts";
import { setSessionCookie } from "@/lib/auth/session-cookie";
import { getDb } from "@/lib/domain/db";
import { signInOn } from "@/lib/shell/actor";
import { reader } from "@/lib/shell/me";
import { clientAddress, signInMissed, signInWait } from "@/lib/shell/request-guard";

export interface PasswordState {
  ok: boolean;
  message: string | null;
}

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/**
 * A signed-in person changes their own password, whatever their role. A wrong current
 * password counts as a wrong sign-in does, under the same email and address (D-052, D-388).
 */
export async function changePasswordAction(_: PasswordState, fd: FormData): Promise<PasswordState> {
  if (!signInOn()) return { ok: false, message: "Sign-in is off, so there is no password to change." };
  const gate = await reader();
  if (!gate.ok) return { ok: false, message: gate.message };
  const address = clientAddress(await headers());
  const wait = signInWait(address, { person: gate.me.email ?? gate.me.personId });
  if (wait) return { ok: false, message: wait };
  const next = text(fd, "password");
  if (next !== text(fd, "confirm")) return { ok: false, message: "The two new passwords do not match." };
  const r = changePassword(getDb(), { person_id: gate.me.personId, current: text(fd, "current"), next });
  if (!r.ok || !r.session) {
    if (r.message.startsWith("Your current password")) signInMissed(address, { person: gate.me.email ?? gate.me.personId });
    return { ok: false, message: r.message };
  }
  await setSessionCookie(r.session);
  return { ok: true, message: r.message };
}
