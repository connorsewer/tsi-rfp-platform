"use server";

import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";
import { forgetTourPlace, hideChecklist, markHintSeen, markTourAt, markTourEnded, markWelcomed, resetOnboarding } from "@/lib/tour/onboarding";
import { PAGE_HINTS } from "@/lib/tour/hints";

/**
 * D-131. Getting started records only where the person is in it, for them alone, so a viewer
 * records it too: these never go through `acting()`, and never change anything anyone else sees.
 */
async function who(): Promise<string | null> {
  return (await currentMe())?.actorId ?? null;
}

export async function tourSeenAction(value: string): Promise<void> {
  const actor = await who();
  if (actor) markTourAt(getDb(), actor, value);
}

export async function tourEndedAction(value: string, finished: boolean): Promise<void> {
  const actor = await who();
  if (actor) markTourEnded(getDb(), actor, value, finished);
}

export async function forgetTourAction(): Promise<void> {
  const actor = await who();
  if (actor) forgetTourPlace(getDb(), actor);
}

export async function hintSeenAction(id: string): Promise<void> {
  const actor = await who();
  if (actor && PAGE_HINTS.some((h) => h.id === id)) markHintSeen(getDb(), actor, id);
}

export async function welcomedAction(): Promise<void> {
  const actor = await who();
  if (actor) markWelcomed(getDb(), actor);
}

export async function hideChecklistAction(): Promise<void> {
  const actor = await who();
  if (actor) hideChecklist(getDb(), actor);
}

export async function resetOnboardingAction(): Promise<void> {
  const actor = await who();
  if (actor) resetOnboarding(getDb(), actor);
}
