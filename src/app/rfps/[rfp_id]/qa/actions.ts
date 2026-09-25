"use server";

import { revalidatePath } from "next/cache";
import type { ActResult } from "@/components/tsi/human-act";
import { getDb } from "@/lib/domain/db";
import { askBuyer, editBuyerQuestion, markBuyerQuestionsSent, recordBuyerAnswer, withdrawBuyerQuestion } from "@/lib/rfp/buyer-questions";
import { writer } from "@/lib/shell/me";
import { gateway } from "@/lib/ai-gateway/index";
import { dropSuggestion, keepSuggestion, startBuyerSuggestions } from "@/lib/rfp/buyer-suggestions";
import { dropAddendumAnswer, recordAddendumAnswer } from "@/lib/rfp/addendum-answers";

/** D-102. The buyer Q&A acts. Each records one event under the actor's name; nothing sends. */

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/qa`);
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  revalidatePath(`/rfps/${rfp_id}/timeline`);
  revalidatePath("/today");
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
/** Who is acting, or the refusal a viewer reads inline. */
async function actor(): Promise<{ id: string } | ActResult> {
  const g = await writer();
  return g.ok ? { id: g.me.actorId } : { ok: false, message: g.message };
}

const done = (rfp_id: string, r: { ok: boolean; message: string }): ActResult => {
  if (r.ok) refresh(rfp_id);
  return { ok: r.ok, message: r.message };
};

export async function askBuyerAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, askBuyer(getDb(), { rfp_id, requirement_id: str(fd, "requirement_id") || null, text: str(fd, "question"), actor_id: a.id }));
}

export async function editBuyerQuestionAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, editBuyerQuestion(getDb(), { rfp_id, id: str(fd, "id"), text: str(fd, "question"), actor_id: a.id }));
}

export async function markSentAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, markBuyerQuestionsSent(getDb(), { rfp_id, ids: fd.getAll("id").map(String), actor_id: a.id }));
}

export async function recordAnswerAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(
    rfp_id,
    recordBuyerAnswer(getDb(), {
      rfp_id,
      id: str(fd, "id"),
      answer: str(fd, "answer"),
      package_item_id: str(fd, "source") || null,
      send_back: fd.get("send_back") === "on",
      actor_id: a.id,
    }),
  );
}

export async function withdrawAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, withdrawBuyerQuestion(getDb(), { rfp_id, id: str(fd, "id"), actor_id: a.id }));
}

/** D-120: a suggested question joins the ones to send, with the person's wording if they changed it. */
export async function keepSuggestionAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, keepSuggestion(getDb(), { rfp_id, key: str(fd, "key"), text: str(fd, "question"), actor_id: a.id }));
}

export async function dropSuggestionAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, dropSuggestion(getDb(), { rfp_id, key: str(fd, "key"), actor_id: a.id }));
}

/** D-120: suggest questions again, from the RFP as it reads now. */
export async function suggestAction(rfp_id: string): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, startBuyerSuggestions(getDb(), gateway, rfp_id));
}

/** AG-14: an answer an addendum gives goes into the log, in the person's wording if they changed it. */
export async function recordAddendumAnswerAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, recordAddendumAnswer(getDb(), { rfp_id, key: str(fd, "key"), answer: str(fd, "answer"), send_back: fd.get("send_back") === "on", actor_id: a.id }));
}

export async function dropAddendumAnswerAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  const a = await actor();
  if (!("id" in a)) return a;
  return done(rfp_id, dropAddendumAnswer(getDb(), { rfp_id, key: str(fd, "key"), actor_id: a.id }));
}
