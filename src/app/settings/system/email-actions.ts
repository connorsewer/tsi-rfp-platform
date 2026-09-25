"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { ownsEmail, setEmailOn, setEmailOwner } from "@/lib/email/setting";
import { sendTestEmail } from "@/lib/email/send";
import { currentMe, superAdmin, type Gate } from "@/lib/shell/me";

/**
 * D-142. Email to people: the owner (Joana by default) or a super admin turns it on or off and
 * sends a test; only a super admin changes the owner.
 */
type Result = { ok: boolean; message: string; admin?: true };

async function ownerOrSuperAdmin(): Promise<Gate> {
  const m = await currentMe();
  if (m && m.role !== "viewer" && ownsEmail(getDb(), m.personId)) return { ok: true, me: m };
  return superAdmin();
}

const done = (r: { ok: boolean; message: string }): Result => {
  if (r.ok) revalidatePath("/", "layout");
  return r;
};

export async function setEmailOnAction(on: boolean): Promise<Result> {
  const gate = await ownerOrSuperAdmin();
  if (!gate.ok) return gate;
  return done(setEmailOn(getDb(), { on, actor_id: gate.me.actorId }));
}

export async function setEmailOwnerAction(person_id: string): Promise<Result> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(setEmailOwner(getDb(), { person_id, actor_id: gate.me.actorId }));
}

export async function sendTestEmailAction(): Promise<Result> {
  const gate = await ownerOrSuperAdmin();
  if (!gate.ok) return gate;
  return sendTestEmail(getDb(), { to_name: gate.me.name, to: gate.me.email, actor_id: gate.me.actorId });
}
