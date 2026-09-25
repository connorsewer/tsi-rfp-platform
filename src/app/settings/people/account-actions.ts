"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { invite, setRole, signOutEverywhere, turnOff, type Role } from "@/lib/auth/accounts";
import { superAdmin } from "@/lib/shell/me";

/** D-089. People › Sign-in: invite someone, change their role, sign them out, or turn it off. Super admins only. */
export interface AccountActionResult {
  ok: boolean;
  message: string;
  /** The one-time link, shown once. */
  link?: string;
  admin?: true;
}

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const role = (fd: FormData) => field(fd, "role") as Role;

async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

function done<T extends { ok: boolean; message: string }>(r: T): AccountActionResult {
  if (r.ok) revalidatePath("/people");
  return { ok: r.ok, message: r.message };
}

export async function inviteAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  if (!ACCOUNT_ROLE.includes(role(fd))) return { ok: false, message: "Pick a role." };
  const r = invite(getDb(), { person_id: field(fd, "person_id"), role: role(fd), actor_id: gate.me.actorId, email: field(fd, "email") || null });
  if (!r.ok || !r.token) return { ok: false, message: r.message };
  revalidatePath("/people");
  return { ok: true, message: r.message, link: `${await origin()}/welcome/${r.token}` };
}

export async function setRoleAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(setRole(getDb(), { person_id: field(fd, "person_id"), role: role(fd), actor_id: gate.me.actorId }));
}

export async function signOutEverywhereAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(signOutEverywhere(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId }));
}

export async function turnOffAction(fd: FormData): Promise<AccountActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(turnOff(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId }));
}
