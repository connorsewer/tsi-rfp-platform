"use server";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/domain/db";
import { practice_rfps } from "@/lib/domain/schema";
import { headers } from "next/headers";
import { acting, canRead, currentMe } from "@/lib/shell/me";
import { hasSiteAccess } from "@/lib/shell/site-gate";
import { gateway } from "@/lib/ai-gateway";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { answerHow, type HowAnswer } from "@/lib/tour/help-answer";
import { practiceProgress, startPractice, type PracticeTask } from "@/lib/tour/practice";
import { chapterStart, tourValue } from "@/lib/tour/steps";
import { forgetTourPlace, hideChecklist, markGuideShown, markHintSeen, markTourAt, markTourEnded, markWelcomed, markWelcomeShown, resetOnboarding } from "@/lib/tour/onboarding";
import { PAGE_HINTS } from "@/lib/tour/hints";

/**
 * D-131. Getting started records only where the person is in it, for them alone, so a viewer
 * records it too: these never go through `acting()`, and never change anything anyone else sees.
 */
async function who(): Promise<string | null> {
  // The site password (or, signed in, the session) first: a review link's page can reach actions too (D-046).
  if (!(await canRead(hasSiteAccess((await headers()).get("authorization"))))) return null;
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

/** D-206: a guidance strip showed; the person's 14 days start from the first one. */
export async function guideShownAction(): Promise<void> {
  const actor = await who();
  if (actor) markGuideShown(getDb(), actor);
}

/** Hide on one page's strip hides them all; the tours stay in the guide and on Today's welcome card. */
export async function hintsOffAction(): Promise<void> {
  const actor = await who();
  if (!actor) return;
  const db = getDb();
  for (const h of PAGE_HINTS) markHintSeen(db, actor, h.id);
}

export async function welcomedAction(): Promise<void> {
  const actor = await who();
  if (actor) markWelcomed(getDb(), actor);
}

export async function welcomeShownAction(): Promise<void> {
  const actor = await who();
  if (actor) markWelcomeShown(getDb(), actor);
}

export async function hideChecklistAction(): Promise<void> {
  const actor = await who();
  if (actor) hideChecklist(getDb(), actor);
}

export async function resetOnboardingAction(): Promise<void> {
  const actor = await who();
  if (actor) resetOnboarding(getDb(), actor);
}

/**
 * D-132. A fresh practice RFP for this person (the last one retires), then the practice chapter's
 * first card on it. It makes rows, so a viewer can't: practising means doing the acts.
 */
export async function startPracticeAction(): Promise<void> {
  const actor = await acting();
  const db = getDb();
  const rfpId = startPractice(db, actor);
  markTourAt(db, actor, tourValue({ chapter: "practice", step: 0, rfpId }));
  redirect(chapterStart("practice", rfpId)!);
}

/** Which practice acts are done, for the tour card. Only for the person's own practice RFP. */
export async function practiceProgressAction(rfpId: string): Promise<Record<PracticeTask, boolean> | null> {
  const actor = await who();
  if (!actor) return null;
  const db = getDb();
  const own = db.select().from(practice_rfps).where(and(eq(practice_rfps.rfp_id, rfpId), eq(practice_rfps.actor_id, actor))).get();
  return own ? practiceProgress(db, rfpId) : null;
}

/**
 * D-134. ⌘K "Ask how": one fast-tier read of the question against the app's help (AI-TASK-030).
 * Only on Enter, never as the person types.
 */
export async function answerHowAction(question: string): Promise<HowAnswer | { error: string }> {
  if (!(await who())) return { error: "Sign in again to ask." };
  const q = question.trim();
  if (q.length < 6) return { error: "Ask in a few more words." };
  try {
    return await answerHow(gateway, q, crypto.randomUUID());
  } catch (e) {
    return { error: e instanceof SpendCeilingError ? "The AI's spend limit is reached, so it cannot answer right now." : "That did not go through. Try again in a moment." };
  }
}
