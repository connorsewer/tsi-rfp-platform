import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { onboarding } from "@/lib/domain/schema";
import { chapter, parseTour, tourValue } from "./steps";

/** D-131. One person's place in getting started, as the shell and Today read it. */
export interface OnboardingState {
  welcomed: boolean;
  tourAt: string | null;
  chaptersDone: string[];
  hintsSeen: string[];
  checklistHidden: boolean;
}

export const FRESH: OnboardingState = { welcomed: false, tourAt: null, chaptersDone: [], hintsSeen: [], checklistHidden: false };

export function onboardingFor(db: Db, actorId: string): OnboardingState {
  const row = db.select().from(onboarding).where(eq(onboarding.actor_id, actorId)).get();
  if (!row) return FRESH;
  return {
    welcomed: !!row.welcomed_at,
    tourAt: row.tour_at,
    chaptersDone: row.chapters_done,
    hintsSeen: row.hints_seen,
    checklistHidden: !!row.checklist_hidden_at,
  };
}

type Patch = Partial<Omit<typeof onboarding.$inferInsert, "actor_id" | "updated_at">>;

function save(db: Db, actorId: string, patch: Patch, now: Date) {
  const at = now.toISOString();
  db.insert(onboarding)
    .values({ actor_id: actorId, ...patch, updated_at: at })
    .onConflictDoUpdate({ target: onboarding.actor_id, set: { ...patch, updated_at: at } })
    .run();
}

const add = (xs: string[], x: string) => (xs.includes(x) ? xs : [...xs, x]);

/** The welcome on Today was answered: a chapter started, or it was closed. */
export function markWelcomed(db: Db, actorId: string, now: Date = new Date()) {
  if (onboardingFor(db, actorId).welcomed) return;
  save(db, actorId, { welcomed_at: now.toISOString() }, now);
}

/** A tour card opened: remember it, so "Take the tour" picks up here. It counts as welcomed. */
export function markTourAt(db: Db, actorId: string, value: string, now: Date = new Date()) {
  const at = parseTour(value);
  if (!at) return;
  const state = onboardingFor(db, actorId);
  const patch: Patch = { tour_at: tourValue(at) };
  if (!state.welcomed) patch.welcomed_at = now.toISOString();
  save(db, actorId, patch, now);
}

/** The tour ended. Finishing a chapter's last card marks the chapter done; closing early keeps the place. */
export function markTourEnded(db: Db, actorId: string, value: string, finished: boolean, now: Date = new Date()) {
  const at = parseTour(value);
  if (!at) return;
  const state = onboardingFor(db, actorId);
  const last = at.step === chapter(at.chapter)!.steps.length - 1;
  if (finished && last) {
    save(db, actorId, { tour_at: null, chapters_done: add(state.chaptersDone, at.chapter), welcomed_at: state.welcomed ? undefined : now.toISOString() }, now);
  } else {
    save(db, actorId, { tour_at: tourValue(at), welcomed_at: state.welcomed ? undefined : now.toISOString() }, now);
  }
}

/** "Not now" on the line that offers to pick the tour back up. */
export function forgetTourPlace(db: Db, actorId: string, now: Date = new Date()) {
  save(db, actorId, { tour_at: null }, now);
}

export function markHintSeen(db: Db, actorId: string, hint: string, now: Date = new Date()) {
  const state = onboardingFor(db, actorId);
  if (state.hintsSeen.includes(hint)) return;
  save(db, actorId, { hints_seen: add(state.hintsSeen, hint) }, now);
}

export function hideChecklist(db: Db, actorId: string, now: Date = new Date()) {
  save(db, actorId, { checklist_hidden_at: now.toISOString() }, now);
}

/** Settings › "Show getting started again": everything back to the start, for this person only. */
export function resetOnboarding(db: Db, actorId: string, now: Date = new Date()) {
  save(db, actorId, { welcomed_at: null, tour_at: null, chapters_done: [], hints_seen: [], checklist_hidden_at: null }, now);
}
