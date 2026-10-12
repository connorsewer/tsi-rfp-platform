"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { acting, operator, superAdmin } from "@/lib/shell/me";
import { emailTouchesList, operatorEmails } from "@/lib/shell/operator";
import { addPerson } from "@/lib/people/directory";
import { serverAction } from "@/lib/actions/server";
import type { IntakeResult } from "@/lib/intake/intake-actions";
import { MAILBOX_CHANNELS, importEmails, type MailboxChannel } from "@/lib/intake/mailbox/import";
import { importedIds, resultLines, type MailboxActResult } from "@/lib/intake/mailbox/lines";
import { classifyInBackground } from "@/lib/intake/auto-classify";

/**
 * Intake's acts, each defined once in `lib/intake/intake-actions.ts` (WO-ask, conversion slice D)
 * and served here to the page's buttons. Importing .eml files and adding someone new to route to
 * stay page-only: one reads files a person picked, the other can touch the operator's list (G-08).
 */

export type ActionResult = IntakeResult;
export type { RouteShare } from "@/lib/intake/route-share";
export type MailboxActionResult = MailboxActResult;

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/** Manual upload path. No mailbox, no portal poller, a person adds what arrived. */
export const createIntake = serverAction("intake_create", (formData: FormData) => ({
  source_channel: field(formData, "source_channel"),
  subject: field(formData, "subject"),
  source_name: field(formData, "source_name"),
  sender_name: field(formData, "sender_name"),
  sender_email: field(formData, "sender_email"),
  portal_name: field(formData, "portal_name"),
  portal_url: field(formData, "portal_url"),
  notes: field(formData, "notes"),
  files: formData.getAll("files").filter((f) => typeof f !== "string"),
}));

/** AI-TASK-001, again or for an item that arrived before reading on arrival. A refused provider comes back as a notice, and the form stays. */
export const classify = serverAction("intake_classify", (intake_event_id: string) => ({ intake_event_id }));

/** Every routing decision but converting and adding to an RFP. Someone not listed is added first, with `addRoutePerson`. */
export const review = serverAction("intake_review", (formData: FormData) => ({
  intake_event_id: field(formData, "intake_event_id"),
  review_outcome: field(formData, "review_outcome"),
  reason: field(formData, "reason"),
  routed_to: field(formData, "routed_to").trim() || null,
}));

/**
 * D-176: someone not on the list yet goes on it with a name and an email, and no sign-in, so an
 * item can be routed to them. A super admin's; G-08: a second row with the operator's address
 * would shut the operator out, so that one is theirs.
 */
export async function addRoutePerson(name: string, email: string): Promise<{ ok: boolean; error?: string; person_id?: string }> {
  const gate = await superAdmin();
  if (!gate.ok) return { ok: false, error: "Only a super admin can add someone new. Pick someone on the list, or ask a super admin to add them." };
  if (emailTouchesList(null, email, operatorEmails())) {
    const op = await operator();
    if (!op.ok) return { ok: false, error: op.message };
  }
  const added = addPerson(getDb(), { name, email, actor_id: gate.me.actorId });
  if (!added.ok || !added.person_id) return { ok: false, error: added.message };
  revalidatePath("/", "layout");
  return { ok: true, person_id: added.person_id };
}

/** D-176: a fresh link and note for an item already routed. The old link stops working. */
export const routeLinkAgain = serverAction("intake_route_link_again", (intake_event_id: string) => ({ intake_event_id }));

/** I-01: every item still waiting on a first read, in the background. */
export const classifyWaiting = serverAction("intake_classify_waiting", () => ({}));

/** I-02: an addendum or Q&A for an RFP already on file. Its files join that package. */
export const addToRfp = serverAction("intake_add_to_rfp", (formData: FormData) => ({ intake_event_id: field(formData, "intake_event_id"), rfp_id: field(formData, "rfp_id"), reason: field(formData, "reason") }));

/** Review then convert, in that order, both attributed to the person who submitted the form. */
export const convert = serverAction("intake_convert", (formData: FormData) => ({
  intake_event_id: field(formData, "intake_event_id"),
  rfp_name: field(formData, "rfp_name"),
  issuer_name: field(formData, "issuer_name"),
  line_of_business: field(formData, "line_of_business"),
  entity: field(formData, "entity"),
  solicitation_number: field(formData, "solicitation_number"),
  rfx_type: field(formData, "rfx_type"),
  due: field(formData, "due").trim(),
  reason: field(formData, "reason"),
}));

// ------------------------------------------------------------ mailbox feed

/**
 * Import emails: .eml files a person saved from Outlook. Each lands as an intake row and is
 * read in the background (I-01); a person still records the outcome.
 */
export async function importEmailFiles(formData: FormData): Promise<MailboxActionResult> {
  const channel = String(formData.get("source_channel") ?? "shared_mailbox");
  if (!MAILBOX_CHANNELS.includes(channel as MailboxChannel)) return { ok: false, error: "Pick where these emails came from.", imported: 0, duplicates: 0, failed: 0, lines: [] };

  const emails: Array<{ name: string; bytes: Buffer }> = [];
  for (const entry of formData.getAll("emails")) {
    if (typeof entry === "string" || entry.size === 0) continue;
    emails.push({ name: entry.name, bytes: Buffer.from(await entry.arrayBuffer()) });
  }
  if (emails.length === 0) return { ok: false, error: "Pick at least one .eml file.", imported: 0, duplicates: 0, failed: 0, lines: [] };

  const summary = await importEmails(getDb(), emails, { source_channel: channel as MailboxChannel, actor_id: (await acting()), actor_type: "user" });
  const ids = importedIds(summary);
  if (ids.length > 0) classifyInBackground(getDb(), gateway, ids);
  revalidatePath("/", "layout");
  return { ok: true, imported: summary.imported, duplicates: summary.duplicates, failed: summary.failed, lines: resultLines(summary) };
}

/** Check mailbox: pull from the configured source (the folder today, Graph once Entra access exists). */
export const checkMailbox = serverAction("intake_check_mailbox", () => ({}));
