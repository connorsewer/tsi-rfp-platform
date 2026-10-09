"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { INTAKE_REVIEW_OUTCOME, INTAKE_SOURCE_CHANNEL, LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { gateway } from "@/lib/ai-gateway/index";
import { acting, operator, superAdmin, writer } from "@/lib/shell/me";
import { emailTouchesList, operatorEmails } from "@/lib/shell/operator";
import { headers } from "next/headers";
import { addPerson } from "@/lib/people/directory";
import { createRouteLink, routeNote } from "@/lib/intake/route-link";
import { NEW_PERSON } from "@/lib/intake/outcomes";
import { emailLink } from "@/lib/email/send";
import { siteUrl } from "@/lib/email/mailer";
import { entityForLine, isEntity } from "@/lib/rfp/entity";
import { readRfxType } from "@/lib/rfp/rfx-type";
import { cleanLine } from "@/lib/shell/clean-text";
import { classifyIntake, convertToRfp, createIntakeEvent, findDuplicateCandidates, reviewIntake } from "@/lib/intake/intake";
import { MAILBOX_CHANNELS, importEmails, type ImportSummary, type MailboxChannel } from "@/lib/intake/mailbox/import";
import { configuredMailboxSource, pullMailbox } from "@/lib/intake/mailbox/sources";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { addIntakeToRfp } from "@/lib/intake/addenda";
import { classifyInBackground } from "@/lib/intake/auto-classify";
import { intake_events, package_items } from "@/lib/domain/schema";
import { continueChain } from "@/lib/chain/steps";
import { and, eq, isNull } from "drizzle-orm";

export interface ActionResult {
  ok: boolean;
  error?: string;
  /** Shown as a notice rather than an error: the work went through in a degraded way. */
  notice?: string;
  intake_event_id?: string;
  rfp_id?: string;
  /** D-176: a routed item's link and note, shown once for the router to send. */
  share?: RouteShare;
}

/** D-176. What the router sends: the note to paste, the link alone, and whether email already took it. */
export interface RouteShare {
  to: string;
  subject: string;
  note: string;
  path: string;
  expires_at: string;
  emailed_to: string | null;
  /** Why email didn't take it, when email is on. */
  email_note: string | null;
}

/** I-01: new mail is read as it arrives. The page shows the suggestion on its next load. */
function readOnArrival(ids: string[]) {
  if (ids.length > 0) classifyInBackground(getDb(), gateway, ids);
}

function refresh(intake_event_id?: string) {
  revalidatePath("/", "layout");
  revalidatePath("/intake");
  if (intake_event_id) revalidatePath(`/intake/${intake_event_id}`);
  revalidatePath("/rfps");
}

/** Manual upload path. No mailbox, no portal poller, a person adds what arrived. */
export async function createIntake(formData: FormData): Promise<ActionResult> {
  const source_channel = String(formData.get("source_channel") ?? "");
  if (!INTAKE_SOURCE_CHANNEL.includes(source_channel as (typeof INTAKE_SOURCE_CHANNEL)[number])) {
    return { ok: false, error: "Pick how this arrived." };
  }
  const subject = cleanLine(formData.get("subject"));
  if (!subject) return { ok: false, error: "A subject is required, it is how duplicates are found." };

  const files: Array<{ original_filename: string; buffer: Buffer }> = [];
  for (const entry of formData.getAll("files")) {
    if (typeof entry === "string" || entry.size === 0) continue;
    files.push({ original_filename: entry.name, buffer: Buffer.from(await entry.arrayBuffer()) });
  }

  const db = getDb();
  const row = createIntakeEvent(db, {
    source_channel: source_channel as (typeof INTAKE_SOURCE_CHANNEL)[number],
    subject,
    source_name: cleanLine(formData.get("source_name")) || null,
    sender: { name: cleanLine(formData.get("sender_name")) || null, email: cleanLine(formData.get("sender_email"), 320) || null },
    portal: { name: cleanLine(formData.get("portal_name")) || null, url: cleanLine(formData.get("portal_url"), 2048) || null },
    notes: String(formData.get("notes") ?? "").trim() || null,
    files,
    actor_id: (await acting()),
  });

  findDuplicateCandidates(db, row.intake_event_id);
  readOnArrival([row.intake_event_id]);
  refresh(row.intake_event_id);
  return { ok: true, intake_event_id: row.intake_event_id };
}

/** AI-TASK-001, again or for an item that arrived before reading on arrival. A refused provider comes back as a notice, and the form stays. */
export async function classify(intake_event_id: string): Promise<ActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const db = getDb();
  const result = await classifyIntake(db, gateway, intake_event_id, `intake-${intake_event_id}`);
  findDuplicateCandidates(db, intake_event_id);
  refresh(intake_event_id);
  if (result.status === "unavailable") {
    return { ok: true, notice: "The classifier couldn't read this one. Route it by hand; nothing waits on it." };
  }
  if (result.status === "cannot_complete_safely") {
    return { ok: true, notice: `The model declined and sent this to owner review. ${result.message}` };
  }
  return { ok: true };
}

/** Every routing decision. `reviewIntake` is the only writer of the outcome. */
export async function review(formData: FormData): Promise<ActionResult> {
  const intake_event_id = String(formData.get("intake_event_id") ?? "");
  const outcome = String(formData.get("review_outcome") ?? "");
  if (!INTAKE_REVIEW_OUTCOME.includes(outcome as (typeof INTAKE_REVIEW_OUTCOME)[number])) {
    return { ok: false, error: "Pick an outcome." };
  }
  if (outcome === "converted_to_rfp_opportunity" || outcome === "added_to_rfp") {
    return { ok: false, error: "That outcome moves files, so it has its own fields. Pick it again and fill them in." };
  }
  const reviewed_by = (await acting());
  const reason = String(formData.get("reason") ?? "").trim();
  // Set-aside M17: a routed item goes to someone by name.
  let routed_to = String(formData.get("routed_to") ?? "").trim();
  const db = getDb();
  if (outcome === "routed" && routed_to === NEW_PERSON) {
    // D-176: someone not on the list yet goes on it with a name and an email, and no sign-in.
    const gate = await superAdmin();
    if (!gate.ok) return { ok: false, error: "Only a super admin can add someone new. Pick someone on the list, or ask a super admin to add them." };
    const new_email = String(formData.get("new_email") ?? "");
    // G-08: a second row with the operator's address would shut the operator out, so that one is theirs.
    if (emailTouchesList(null, new_email, operatorEmails())) {
      const op = await operator();
      if (!op.ok) return { ok: false, error: op.message };
    }
    const added = addPerson(db, { name: String(formData.get("new_name") ?? ""), email: new_email, actor_id: reviewed_by });
    if (!added.ok || !added.person_id) return { ok: false, error: added.message };
    routed_to = added.person_id;
  }
  if (outcome === "routed" && !routed_to) return { ok: false, error: "Pick who it goes to." };

  try {
    reviewIntake(db, { intake_event_id, review_outcome: outcome as (typeof INTAKE_REVIEW_OUTCOME)[number], reviewed_by, reason, routed_to });
  } catch (error) {
    const message = (error as Error).message;
    return { ok: false, error: message.startsWith("close_reason_present") ? "Closing an intake event needs a reason. Say why it is not a fit." : message };
  }
  const share = outcome === "routed" ? await shareRoute(intake_event_id, reviewed_by) : undefined;
  refresh(intake_event_id);
  if (share && "error" in share) return { ok: true, intake_event_id, notice: `Routed. ${share.error}` };
  return { ok: true, intake_event_id, share };
}

/** D-176: the link and note for a routed item, emailed too when email is on. */
async function shareRoute(intake_event_id: string, actor_id: string): Promise<RouteShare | { error: string }> {
  const db = getDb();
  const made = createRouteLink(db, { intake_event_id, requested_by: actor_id });
  if (!made.ok) return { error: made.message };
  const sent = await emailLink(db, {
    kind: "intake_route",
    person_id: made.request.reviewer_person_id,
    path: made.path,
    requested_by: actor_id,
    review_ids: [made.request.review_id],
    due_at: made.request.due_at,
    expires_at: made.expires_at,
    topic: made.subject.replace(/^For your review: /, ""),
    body: made.note_body,
  });
  const url = `${siteUrl(process.env) || (await origin())}${made.path}`;
  return {
    to: made.to_name,
    subject: made.subject,
    note: routeNote(made.note_body, { url, expires_at: made.expires_at, from_name: made.from_name }),
    path: made.path,
    expires_at: made.expires_at,
    emailed_to: sent.sent ? sent.to : null,
    email_note: sent.sent || sent.why === "off" ? null : sent.why === "no_address" ? `${made.to_name} has no email address on People, so nothing was emailed.` : `The email didn't go (${sent.message}).`,
  };
}

/** The site's own address from the request, when APP_URL isn't set. */
async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  return host ? `${h.get("x-forwarded-proto") ?? "https"}://${host}` : "";
}

/** D-176: a fresh link and note for an item already routed. The old link stops working. */
export async function routeLinkAgain(intake_event_id: string): Promise<ActionResult> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, error: gate.message };
  const share = await shareRoute(intake_event_id, gate.me.actorId);
  refresh(intake_event_id);
  if ("error" in share) return { ok: false, error: share.error };
  return { ok: true, intake_event_id, share };
}

/** I-01: every item still waiting on a first read, in the background. */
export async function classifyWaiting(): Promise<ActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const db = getDb();
  const ids = db
    .select({ id: intake_events.intake_event_id })
    .from(intake_events)
    .where(and(isNull(intake_events.review_outcome), eq(intake_events.classification, "unclassified")))
    .all()
    .map((r) => r.id);
  classifyInBackground(db, gateway, ids);
  return { ok: true, notice: ids.length ? `Reading ${ids.length} ${ids.length === 1 ? "item" : "items"}. Suggestions appear as each one finishes.` : "Nothing is waiting to be read." };
}

/** I-02: an addendum or Q&A for an RFP already on file. Its files join that package. */
export async function addToRfp(formData: FormData): Promise<ActionResult> {
  const intake_event_id = String(formData.get("intake_event_id") ?? "");
  const rfp_id = String(formData.get("rfp_id") ?? "");
  if (!rfp_id) return { ok: false, error: "Pick the RFP this belongs to." };
  try {
    const r = await addIntakeToRfp(getDb(), { intake_event_id, rfp_id, added_by: (await acting()), reason: String(formData.get("reason") ?? "").trim() || null });
    // An addendum's files re-run the inventory, as adding files on Package does.
    if (r.files > 0) continueChain(getDb(), gateway, r.rfp_id, "files_added");
    refresh(intake_event_id);
    revalidatePath(`/rfps/${rfp_id}`, "layout");
    return { ok: true, intake_event_id, rfp_id: r.rfp_id };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/** Review then convert, in that order, both attributed to the person who submitted the form. */
export async function convert(formData: FormData): Promise<ActionResult> {
  const intake_event_id = String(formData.get("intake_event_id") ?? "");
  const rfp_name = cleanLine(formData.get("rfp_name"));
  const issuer_name = cleanLine(formData.get("issuer_name"));
  const lob = String(formData.get("line_of_business") ?? "");
  const entity = String(formData.get("entity") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const due = String(formData.get("due") ?? "").trim();
  const converted_by = await acting();

  if (!rfp_name) return { ok: false, error: "Name the RFP." };
  if (!issuer_name) return { ok: false, error: "Name the issuer." };
  if (!LINE_OF_BUSINESS.includes(lob as LineOfBusiness)) return { ok: false, error: "Pick a line of business." };
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return { ok: false, error: "Enter the due date as a day, or leave it blank." };

  const db = getDb();
  try {
    reviewIntake(db, { intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: converted_by, reason });
    const result = await convertToRfp(db, {
      intake_event_id,
      converted_by,
      rfp_name,
      issuer_name,
      line_of_business: lob as LineOfBusiness,
      entity: isEntity(entity) ? entity : entityForLine(lob),
      solicitation_number: cleanLine(formData.get("solicitation_number")) || null,
      // AI plan 3.5: what the person kept of intake's draft. A blank type is nobody's read.
      rfx_type: readRfxType(String(formData.get("rfx_type") ?? "")),
      submission_deadline: due || null,
    });
    // The files that came with the notice are the package's first files: classify them now, as adding files does.
    if (db.select({ id: package_items.package_item_id }).from(package_items).where(eq(package_items.rfp_id, result.rfp_id)).limit(1).get()) {
      continueChain(db, gateway, result.rfp_id, "files_added");
    }
    refresh(intake_event_id);
    return { ok: true, intake_event_id, rfp_id: result.rfp_id };
  } catch (error) {
    return { ok: false, error: plainError(error) };
  }
}

// ------------------------------------------------------------ mailbox feed

export interface MailboxActionResult {
  ok: boolean;
  error?: string;
  imported: number;
  duplicates: number;
  failed: number;
  lines: Array<{ name: string; status: "imported" | "duplicate" | "failed"; detail: string; intake_event_id?: string }>;
  warnings?: string[];
  /** Where Check mailbox read from, for the result line. */
  source?: string;
}

const EMPTY = { imported: 0, duplicates: 0, failed: 0, lines: [] };

const importedIds = (summary: ImportSummary) => summary.results.flatMap((r) => (r.status === "imported" && r.intake_event_id ? [r.intake_event_id] : []));

function resultLines(summary: ImportSummary): MailboxActionResult["lines"] {
  return summary.results.map((r) =>
    r.status === "imported"
      ? { name: r.name, status: r.status, detail: r.subject ?? "No subject", intake_event_id: r.intake_event_id }
      : r.status === "duplicate"
        ? { name: r.name, status: r.status, detail: r.subject ?? "No subject", intake_event_id: r.existing_intake_event_id }
        : { name: r.name, status: r.status, detail: r.error },
  );
}

/**
 * Import emails: .eml files a person saved from Outlook. Each lands as an intake row and is
 * read in the background (I-01); a person still records the outcome.
 */
export async function importEmailFiles(formData: FormData): Promise<MailboxActionResult> {
  const channel = String(formData.get("source_channel") ?? "shared_mailbox");
  if (!MAILBOX_CHANNELS.includes(channel as MailboxChannel)) return { ok: false, error: "Pick where these emails came from.", ...EMPTY };

  const emails: Array<{ name: string; bytes: Buffer }> = [];
  for (const entry of formData.getAll("emails")) {
    if (typeof entry === "string" || entry.size === 0) continue;
    emails.push({ name: entry.name, bytes: Buffer.from(await entry.arrayBuffer()) });
  }
  if (emails.length === 0) return { ok: false, error: "Pick at least one .eml file.", ...EMPTY };

  const summary = await importEmails(getDb(), emails, { source_channel: channel as MailboxChannel, actor_id: (await acting()), actor_type: "user" });
  readOnArrival(importedIds(summary));
  refresh();
  return { ok: true, imported: summary.imported, duplicates: summary.duplicates, failed: summary.failed, lines: resultLines(summary) };
}

/** Check mailbox: pull from the configured source (the folder today, Graph once Entra access exists). */
export async function checkMailbox(): Promise<MailboxActionResult> {
  const source = configuredMailboxSource();
  const status = source.status();
  const gate = await writer();
  if (!gate.ok) return { ok: false, error: gate.message, source: status.detail, ...EMPTY };
  const result = await pullMailbox(getDb(), source);
  if (!result.ok) return { ok: false, error: result.error, source: status.detail, ...EMPTY };
  readOnArrival(importedIds(result));
  if (result.results.length > 0) refresh();
  return {
    ok: true,
    imported: result.imported,
    duplicates: result.duplicates,
    failed: result.failed,
    lines: resultLines(result),
    warnings: result.warnings,
    source: status.detail,
  };
}
