import { z } from "zod";
import { policy } from "@/config/policy";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import { emailLink, linkNote } from "@/lib/email/send";
import { emailOn } from "@/lib/email/setting";
import { dueInput, dueRefusal, dueSentence, sendDueAt } from "@/lib/review/due-choice";
import { LOST_LINK } from "@/lib/review/link-words";
import { formOn, openFormSend, pagesWords, personName, placeChoices, placeForm } from "./form-place";
import { formSendCheck, sendForm, takeBackForm } from "./form-send";

/**
 * D-412. The forms work list's acts, each defined once for the page's buttons and Ask. Linking a form
 * to its place and sending it to an expert are a person's press (class confirm): the person chooses the
 * place and the expert, and Ask only offers the card. Take back is Undo-able. A reminder for a form is
 * Today's expert reminder (`expert_reminder_copy`), which already covers a form's reply-by day.
 */

const rfp_id = z.string().min(1).describe("The RFP's id.");
const required_artifact_id = z.string().min(1).describe("The form's id, from Requirements › Forms and exhibits (artifacts[].id).");

export const FORM_ACTIONS = {
  artifact_link: defineAction({
    name: "artifact_link",
    title: "Link a form to its pages in the RFP",
    describe: "Links a form to the heading or file in the RFP that holds it, with its pages, so it can be sent to an expert.",
    class: "confirm",
    who: "writer",
    undo: "none",
    // D-488: linking again replaces the place.
    back: { act: "artifact_link" },
    input: z.object({
      rfp_id,
      required_artifact_id,
      // The person names the place; Signet's closest match is a suggestion, never their word.
      package_item_id: z.string().min(1).describe("The PDF the form is in, from the form's place choices (form_places). When the person named no place, ask which first; never choose one for them."),
      heading_requirement_id: z.string().min(1).nullish().describe("The heading the form sits under, from the same choices; null for a form that is a file of its own."),
      from_page: z.number().int().min(1).describe("The form's first page in that file."),
      to_page: z.number().int().min(1).describe("The form's last page in that file."),
    }),
    person: [],
    preview: (i, { db }) => {
      const form = formOn(db, i.rfp_id, i.required_artifact_id);
      if (!form) return refuse("invalid_input", "That form is not on the list any more.");
      const out = openFormSend(db, i.rfp_id, form.required_artifact_id);
      if (out) return refuse("invalid_input", `${personName(db)(out.person_id)} has this form. Take it back first.`);
      const place = placeChoices(db, i.rfp_id, form.required_artifact_id).find((c) => c.package_item_id === i.package_item_id && c.requirement_id === (i.heading_requirement_id ?? null));
      if (!place) return refuse("invalid_input", "That place is not in this RFP's PDFs. Choose one from the list.");
      return {
        says: `Link ${form.name} to ${place.title}, ${pagesWords({ from_page: i.from_page, to_page: i.to_page })}. The expert gets those pages, and the RFP viewer marks them "This is a form".`,
        shows: { form: form.name, place: place.title, pages: pagesWords({ from_page: i.from_page, to_page: i.to_page }) },
        versions: { [`form_place:${form.required_artifact_id}`]: digest(JSON.stringify(form.form_place)) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/requirements`, `/rfps/${i.rfp_id}/package`],
    run: (i, { db, principal }) => {
      const r = placeForm(db, { rfp_id: i.rfp_id, required_artifact_id: i.required_artifact_id, requirement_id: i.heading_requirement_id ?? null, package_item_id: i.package_item_id, from_page: i.from_page, to_page: i.to_page, actor_id: principal.actor_id, via: principal.via === "ask" ? "ask" : undefined }, personName(db));
      return r.ok ? { ok: true, message: r.message } : r;
    },
  }),

  form_send: defineAction({
    name: "form_send",
    title: "Send a form to an expert to fill in",
    describe: "Puts one form on an expert's link to fill in and send back: they download its pages and upload the completed copy, which Signet keeps and does not read.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "form_take_back" },
    input: z.object({
      rfp_id,
      required_artifact_id,
      sme_person_id: z.string().min(1).describe("The expert the person named, from People. When they named nobody, ask who first; never choose one for them."),
      due: dueInput,
    }),
    person: [],
    preview: (i, { db }) => {
      const check = formSendCheck(db, { rfp_id: i.rfp_id, required_artifact_id: i.required_artifact_id, person_id: i.sme_person_id });
      if (!check.ok) return refuse("invalid_input", check.message);
      const refused = i.due ? dueRefusal(i.due) : null;
      if (refused) return refuse("invalid_input", refused);
      const how = emailOn(db) ? "emailed" : "shown once to send yourself";
      return {
        says: `Send ${check.form.name} to ${check.person.name} to fill in. ${check.person.name.split(" ")[0]} gets ${pagesWords(check.place)} of ${check.file} and an Upload completed copy button. ${dueSentence(sendDueAt(i.due, policy.sme.default_question_due_days.value))} A new link is ${how}.`,
        shows: { form: check.form.name, to: check.person.name, pages: pagesWords(check.place) },
        versions: { [`form_send:${check.form.required_artifact_id}`]: digest(JSON.stringify(check.form.form_place), check.form.provided) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: async (i, { db, principal }) => {
      const sent = sendForm(db, { rfp_id: i.rfp_id, required_artifact_id: i.required_artifact_id, person_id: i.sme_person_id, actor_id: principal.actor_id, due: i.due, via: principal.via === "ask" ? "ask" : undefined });
      if (!sent.ok) return sent;
      const r = sent.result;
      const first = r.person.split(" ")[0];
      if (!r.path) return { ok: true, message: `Sent. It is on the expert link ${first} already has. Tell ${first} it is there.` };
      const form = formOn(db, i.rfp_id, i.required_artifact_id);
      const mailed = await emailLink(db, {
        kind: "expert_question",
        person_id: i.sme_person_id,
        path: r.path,
        requested_by: principal.actor_id,
        review_ids: [r.review_id],
        rfp_id: i.rfp_id,
        due_at: r.due_at,
        expires_at: r.expires_at ?? "",
        topic: `${form?.name ?? "A form"}: please fill in`,
        body: `${form?.name ?? "A form"} is on your link. Download its pages, fill them in, and upload the completed copy there.`,
      });
      return {
        ok: true,
        message: `Sent to ${r.person}.${r.replaced ? ` ${first}'s earlier link stopped working.` : ""} ${linkNote(mailed, `Send ${first} the link yourself. ${LOST_LINK}`)}`.trim(),
        packets: [{ path: r.path, expires_at: r.expires_at ?? "", reviewer: r.person, gates: 1, emailed_to: mailed.sent ? mailed.to : null }],
      };
    },
  }),

  form_take_back: defineAction({
    name: "form_take_back",
    title: "Take a form back from an expert",
    describe: "Closes a form's send, so the expert's link stops taking a copy of it and any copy already sent back stays usable.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => {
      const form = formOn(db, i.rfp_id, i.required_artifact_id);
      if (!form) return refuse("invalid_input", "That form is not on the list any more.");
      const out = openFormSend(db, i.rfp_id, form.required_artifact_id);
      if (!out) return refuse("invalid_input", `${form.name} is not out with an expert.`);
      const who = personName(db)(out.person_id);
      return { says: `Take ${form.name} back from ${who}. Their link stops taking a copy of it.`, shows: { form: form.name, from: who }, versions: { [`form_send:${out.expert_document_id}`]: digest(out.closed_at) } };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: (i, { db, principal }) => takeBackForm(db, { rfp_id: i.rfp_id, required_artifact_id: i.required_artifact_id, actor_id: principal.actor_id }),
  }),
};
