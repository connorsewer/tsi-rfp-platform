import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { expert_documents, people, sme_questions } from "@/lib/domain/schema";
import { closedRefusal } from "@/lib/draft/draft";
import { dueRefusal } from "@/lib/review/due-choice";
import { makeExpertRequest } from "@/lib/review/expert-desk";
import { closeDocument } from "@/lib/review/expert-document-view";
import { approveDispatch, QUESTION_SUBJECT_MAX } from "@/lib/review/sme";
import { formOn, openFormSend, outRefusal, pagesWords, personName, placeChoices, placeGone } from "./form-place";

/**
 * D-412. A form sent to one expert to fill in and send back. It goes on their one link like any send
 * (D-212): one `expert_documents` row of kind `complete_form` that names the form, and one expert
 * question, which holds the reply-by day, its review request and late, so Today's reminders and the
 * late chip read it as they read any question. The expert downloads the form's own pages, fills them
 * in and uploads the completed copy, which Signet keeps and never reads (D-337b1). A form has one open
 * send at a time. Take back closes the send (D-270's Close review): the link stops taking uploads, and
 * a copy already sent back stays usable.
 */

type Refused = { ok: false; message: string; next?: "take_back" | "link" };

const nameOf = personName;

/** What the expert reads for a form. Never a model's words. */
export function formQuestion(name: string, pages: string, file: string): { subject: string; body: string } {
  return {
    subject: `${name}: fill in and send back`.slice(0, QUESTION_SUBJECT_MAX),
    body: `Download ${pages} of ${file}. Fill in the form, sign where it asks, and upload the completed copy here. If this form is not yours to fill in, say who should.`,
  };
}

export interface FormSent {
  expert_document_id: string;
  person: string;
  path: string | null;
  expires_at: string | null;
  replaced: boolean;
  due_at: string | null;
  review_id: string;
}

/** Why this form cannot go out now, or what it goes out with. The dialog and Ask's card both ask here. */
export function formSendCheck(db: Db, input: { rfp_id: string; required_artifact_id: string; person_id: string }) {
  const closed = closedRefusal(db, input.rfp_id, "sent");
  if (closed) return { ok: false as const, message: closed };
  const form = formOn(db, input.rfp_id, input.required_artifact_id);
  if (!form) return { ok: false as const, message: "That form is not on the list any more. Reload and try again." };
  if (form.provided) return { ok: false as const, message: `${form.name} is in the bid already. Remove it on its row first if it needs filling in again.` };
  const place = form.form_place;
  if (!place) return { ok: false as const, message: "Link it to the RFP first, so the expert gets its pages.", next: "link" as const };
  if (placeGone(db, input.rfp_id, place)) return { ok: false as const, message: "Its place in the RFP was removed. Link again.", next: "link" as const };
  const out = outRefusal(db, input.rfp_id, form.required_artifact_id, nameOf(db));
  if (out) return out;
  const person = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!person) return { ok: false as const, message: "That person is not on People." };
  const file = placeChoices(db, input.rfp_id, form.required_artifact_id).find((c) => c.package_item_id === place.package_item_id)?.file ?? "the RFP";
  return { ok: true as const, form, place, person, file, words: formQuestion(form.name, pagesWords(place), file) };
}

export function sendForm(
  db: Db,
  input: { rfp_id: string; required_artifact_id: string; person_id: string; actor_id: string; due?: string | null; via?: "ask"; now?: Date },
): { ok: true; result: FormSent; message: string } | Refused {
  if (!input.actor_id) return { ok: false, message: "Sending to an expert needs a named person." };
  const refused = input.due ? dueRefusal(input.due, input.now) : null;
  if (refused) return { ok: false, message: refused };
  const check = formSendCheck(db, input);
  if (!check.ok) return check;
  const { form, place, person, words } = check;
  const now = input.now ?? new Date();
  try {
    const result = db.transaction((): FormSent => {
      const doc = db
        .insert(expert_documents)
        .values({
          rfp_id: input.rfp_id,
          person_id: person.person_id,
          package_item_id: place.package_item_id,
          heading_requirement_id: place.requirement_id,
          title: form.name,
          mode: "items",
          ask_kind: "complete_form",
          required_artifact_id: form.required_artifact_id,
          created_by: input.actor_id,
          created_at: now.toISOString(),
        })
        .returning()
        .get();
      const q = db
        .insert(sme_questions)
        .values({ rfp_id: input.rfp_id, requirement_id: null, response_item_id: null, domain: "forms", sme_person_id: person.person_id, subject: words.subject, body: words.body, status: "pending_dispatch_approval", expert_document_id: doc.expert_document_id })
        .returning()
        .get();
      recordEvent(db, {
        correlation_id: `sme-${q.sme_question_id}`,
        rfp_id: input.rfp_id,
        event_type: "sme_question.drafted",
        actor_type: "user",
        actor_id: input.actor_id,
        previous_state: "draft",
        new_state: "pending_dispatch_approval",
        related_object_type: "sme_question",
        related_object_id: q.sme_question_id,
        metadata: { domain: q.domain, routing: "picked", recipient_name: person.name, requirement_id: null, from: "form", expert_document_id: doc.expert_document_id, required_artifact_id: form.required_artifact_id },
      });
      const approved = approveDispatch(db, { sme_question_id: q.sme_question_id, approved_by: input.actor_id, due: input.due, now });
      if (!approved.ok) throw new Error(approved.error);
      const link = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: person.person_id, requested_by: input.actor_id, requested_action: words.subject, due_at: approved.question.due_at, now });
      if (!link.ok) throw new Error(link.message);
      recordEvent(db, {
        correlation_id: doc.expert_document_id,
        rfp_id: input.rfp_id,
        event_type: "expert_document.sent",
        actor_type: "user",
        actor_id: input.actor_id,
        previous_state: null,
        new_state: "sent",
        reason: null,
        related_object_type: "expert_document",
        related_object_id: doc.expert_document_id,
        metadata: {
          person_id: person.person_id,
          recipient_name: person.name,
          title: form.name,
          mode: "items",
          ask_kind: "complete_form",
          items: 1,
          required_artifact_id: form.required_artifact_id,
          pages: { from: place.from_page, to: place.to_page },
          package_item_id: place.package_item_id,
          heading_requirement_id: place.requirement_id,
          ...(input.via ? { via: input.via } : {}),
        },
      });
      return { expert_document_id: doc.expert_document_id, person: person.name, path: link.path, expires_at: link.expires_at, replaced: link.replaced, due_at: approved.question.due_at, review_id: link.request.review_id };
    });
    return { ok: true, result, message: `${form.name} is on ${person.name}'s link.` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "It was not sent. Try again." };
  }
}

/** Take back: closes the form's open send. A copy the expert already sent back stays usable, and Use this copy is never undone by it. */
export function takeBackForm(db: Db, input: { rfp_id: string; required_artifact_id: string; actor_id: string; now?: Date }): { ok: true; message: string } | Refused {
  const form = formOn(db, input.rfp_id, input.required_artifact_id);
  if (!form) return { ok: false, message: "That form is not on the list any more. Reload and try again." };
  const out = openFormSend(db, input.rfp_id, form.required_artifact_id);
  if (!out) return { ok: false, message: `Nothing to take back: ${form.name} is not out with an expert.` };
  const closed = closeDocument(db, { rfp_id: input.rfp_id, expert_document_id: out.expert_document_id, actor_id: input.actor_id, now: input.now });
  if (!closed.ok) return closed;
  const who = nameOf(db)(out.person_id);
  return { ok: true, message: `Took ${form.name} back from ${who}. Their link no longer takes a copy of it.` };
}
