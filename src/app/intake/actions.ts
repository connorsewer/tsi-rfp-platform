"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { INTAKE_REVIEW_OUTCOME, INTAKE_SOURCE_CHANNEL, LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { gateway } from "@/lib/ai-gateway/index";
import { acting, writer } from "@/lib/shell/me";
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
  const routed_to = String(formData.get("routed_to") ?? "").trim();
  if (outcome === "routed" && !routed_to) return { ok: false, error: "Pick who it goes to." };

  try {
    reviewIntake(getDb(), { intake_event_id, review_outcome: outcome as (typeof INTAKE_REVIEW_OUTCOME)[number], reviewed_by, reason, routed_to });
  } catch (error) {
    const message = (error as Error).message;
    return { ok: false, error: message.startsWith("close_reason_present") ? "Closing an intake event needs a reason. Say why it is not a fit." : message };
  }
  refresh(intake_event_id);
  return { ok: true, intake_event_id };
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
  if (!reason) return { ok: false, error: "Say why this one is worth a record. It goes on the audit trail." };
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
