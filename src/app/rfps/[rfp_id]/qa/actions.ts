"use server";

import { revalidatePath } from "next/cache";
import type { ActResult } from "@/components/tsi/human-act";
import { getDb } from "@/lib/domain/db";
import { askBuyer, editBuyerQuestion, markBuyerQuestionsSent, recordBuyerAnswer, withdrawBuyerQuestion } from "@/lib/rfp/buyer-questions";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

/** D-102. The buyer Q&A acts. Each records one event under the actor's name; nothing sends. */

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/qa`);
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  revalidatePath(`/rfps/${rfp_id}/timeline`);
  revalidatePath("/today");
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const done = (rfp_id: string, r: { ok: boolean; message: string }): ActResult => {
  if (r.ok) refresh(rfp_id);
  return { ok: r.ok, message: r.message };
};

export async function askBuyerAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  return done(rfp_id, askBuyer(getDb(), { rfp_id, requirement_id: str(fd, "requirement_id") || null, text: str(fd, "question"), actor_id: DEMO_ACTOR_ID }));
}

export async function editBuyerQuestionAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  return done(rfp_id, editBuyerQuestion(getDb(), { rfp_id, id: str(fd, "id"), text: str(fd, "question"), actor_id: DEMO_ACTOR_ID }));
}

export async function markSentAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  return done(rfp_id, markBuyerQuestionsSent(getDb(), { rfp_id, ids: fd.getAll("id").map(String), actor_id: DEMO_ACTOR_ID }));
}

export async function recordAnswerAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  return done(
    rfp_id,
    recordBuyerAnswer(getDb(), {
      rfp_id,
      id: str(fd, "id"),
      answer: str(fd, "answer"),
      package_item_id: str(fd, "source") || null,
      send_back: fd.get("send_back") === "on",
      actor_id: DEMO_ACTOR_ID,
    }),
  );
}

export async function withdrawAction(rfp_id: string, fd: FormData): Promise<ActResult> {
  return done(rfp_id, withdrawBuyerQuestion(getDb(), { rfp_id, id: str(fd, "id"), actor_id: DEMO_ACTOR_ID }));
}
