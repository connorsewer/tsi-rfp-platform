"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { acceptInvite, firstSuperAdmin, safeNext, signIn, signOut } from "@/lib/auth/accounts";
import { setSessionCookie as setSession } from "@/lib/auth/session-cookie";
import { getDb } from "@/lib/domain/db";
import { passwordMatches } from "@/lib/shell/admin-gate";
import { SESSION_COOKIE, signInOn } from "@/lib/shell/actor";
import { clientAddress, signInMissed, signInPassed, signInWait, type PasswordOf } from "@/lib/shell/request-guard";

/** D-089. Signing in and out. Wrong passwords count per person at an address, and for the address as a whole (D-052, D-388). */
export interface SignInState {
  message: string | null;
  /** What was typed (never a password), put back after a refusal. */
  values?: Record<string, string>;
}

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function limited(who: PasswordOf): Promise<string | null> {
  return signInWait(clientAddress(await headers()), who);
}

async function missed(who: PasswordOf) {
  signInMissed(clientAddress(await headers()), who);
}

export async function signInAction(_: SignInState, fd: FormData): Promise<SignInState> {
  if (!signInOn()) redirect("/today");
  const values = { email: text(fd, "email") };
  const wait = await limited({ person: values.email });
  if (wait) return { message: wait, values };
  const r = signIn(getDb(), { email: values.email, password: text(fd, "password"), address: clientAddress(await headers()) });
  if (!r.ok || !r.session) {
    await missed({ person: values.email });
    return { message: r.message, values };
  }
  signInPassed(clientAddress(await headers()), { person: values.email });
  await setSession(r.session);
  redirect(safeNext(text(fd, "next")));
}

/**
 * The first super admin. It asks for the workspace's admin password, or the site password when
 * there is none, so only someone who already holds the keys can claim it.
 */
export async function firstAdminAction(_: SignInState, fd: FormData): Promise<SignInState> {
  if (!signInOn()) redirect("/today");
  const values = { name: text(fd, "name"), email: text(fd, "email") };
  const wait = await limited({ shared: process.env.ADMIN_PASSWORD ? "admin" : "site" });
  if (wait) return { message: wait, values };
  const key = process.env.ADMIN_PASSWORD || process.env.SITE_PASSWORD;
  if (!key) return { message: "Set ADMIN_PASSWORD on the server first. It proves you may set up sign-in.", values };
  if (!passwordMatches(text(fd, "key"), key)) {
    await missed({ shared: process.env.ADMIN_PASSWORD ? "admin" : "site" });
    return { message: `That is not the ${process.env.ADMIN_PASSWORD ? "admin" : "site"} password.`, values };
  }
  const r = firstSuperAdmin(getDb(), { name: text(fd, "name"), email: text(fd, "email"), password: text(fd, "password"), proof: process.env.ADMIN_PASSWORD ? "admin" : "site" });
  if (!r.ok || !r.session) return { message: r.message, values };
  await setSession(r.session);
  redirect("/people");
}

export async function acceptInviteAction(_: SignInState, fd: FormData): Promise<SignInState> {
  const password = text(fd, "password");
  if (password !== text(fd, "confirm")) return { message: "The two passwords do not match." };
  const r = acceptInvite(getDb(), { token: text(fd, "token"), password });
  if (!r.ok || !r.session) return { message: r.message };
  await setSession(r.session);
  redirect("/today");
}

export async function signOutAction() {
  const jar = await cookies();
  signOut(getDb(), jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  redirect(signInOn() ? "/sign-in" : "/today");
}
