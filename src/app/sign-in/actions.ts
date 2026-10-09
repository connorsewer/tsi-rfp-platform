"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { acceptInvite, firstSuperAdmin, safeNext, SESSION_DAYS, signIn, signOut } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import { passwordMatches } from "@/lib/shell/admin-gate";
import { SESSION_COOKIE, signInOn } from "@/lib/shell/actor";
import { clientAddress, counters } from "@/lib/shell/request-guard";

/** D-089. Signing in and out. Wrong passwords share the address lockout with the site gate (D-052). */
export interface SignInState {
  message: string | null;
  /** What was typed (never a password), put back after a refusal. */
  values?: Record<string, string>;
}

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function setSession(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
}

async function limited(): Promise<string | null> {
  const address = clientAddress(await headers());
  return counters.failedSignIns.blocked(address) ? "Too many wrong passwords. Wait a few minutes, then try again." : null;
}

async function missed() {
  counters.failedSignIns.hit(clientAddress(await headers()));
}

export async function signInAction(_: SignInState, fd: FormData): Promise<SignInState> {
  if (!signInOn()) redirect("/today");
  const values = { email: text(fd, "email") };
  const wait = await limited();
  if (wait) return { message: wait, values };
  const r = signIn(getDb(), { email: text(fd, "email"), password: text(fd, "password"), address: clientAddress(await headers()) });
  if (!r.ok || !r.session) {
    await missed();
    return { message: r.message, values };
  }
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
  const wait = await limited();
  if (wait) return { message: wait, values };
  const key = process.env.ADMIN_PASSWORD || process.env.SITE_PASSWORD;
  if (!key) return { message: "Set ADMIN_PASSWORD on the server first. It proves you may set up sign-in.", values };
  if (!passwordMatches(text(fd, "key"), key)) {
    await missed();
    return { message: `That isn't the ${process.env.ADMIN_PASSWORD ? "admin" : "site"} password.`, values };
  }
  const r = firstSuperAdmin(getDb(), { name: text(fd, "name"), email: text(fd, "email"), password: text(fd, "password") });
  if (!r.ok || !r.session) return { message: r.message, values };
  await setSession(r.session);
  redirect("/people");
}

export async function acceptInviteAction(_: SignInState, fd: FormData): Promise<SignInState> {
  const password = text(fd, "password");
  if (password !== text(fd, "confirm")) return { message: "The two passwords don't match." };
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
