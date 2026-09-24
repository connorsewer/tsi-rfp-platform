"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { INTAKE_REVIEW_OUTCOME, INTAKE_SOURCE_CHANNEL, LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { gateway } from "@/lib/ai-gateway/index";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { entityForLine, isEntity } from "@/lib/rfp/entity";
import { cleanLine } from "@/lib/shell/clean-text";
import { classifyIntake, convertToRfp, createIntakeEvent, findDuplicateCandidates, reviewIntake } from "@/lib/intake/intake";
import { MAILBOX_CHANNELS, importEmails, type ImportSummary, type MailboxChannel } from "@/lib/intake/mailbox/import";
import { configuredMailboxSource, pullMailbox } from "@/lib/intake/mailbox/sources";
import { plainError } from "@/lib/ai-gateway/plain-error";

export interface ActionResult {
  ok: boolean;
  error?: string;
  /** Shown as a notice rather than an error: the work went through in a degraded way. */
  notice?: string;
  intake_event_id?: string;
  rfp_id?: string;
}

function refresh(intake_event_id?: string) {
  revalidatePath("/", "layout");
  revalidatePath("/intake");
  if (intake_event_id) revalidatePath(`/intake/${intake_event_id}`);
  revalidatePath("/work");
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
    actor_id: DEMO_ACTOR_ID,
  });

  findDuplicateCandidates(db, row.intake_event_id);
  refresh(row.intake_event_id);
  return { ok: true, intake_event_id: row.intake_event_id };
}

/** AI-TASK-001. A refused provider comes back as a notice, and the review form stays. */
export async function classify(intake_event_id: string): Promise<ActionResult> {
  const db = getDb();
  const result = await classifyIntake(db, gateway, intake_event_id, `intake-${intake_event_id}`);
  findDuplicateCandidates(db, intake_event_id);
  refresh(intake_event_id);
  if (result.status === "unavailable") {
    return { ok: true, notice: `Classification unavailable, review manually. The provider said: ${result.message}` };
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
  if (outcome === "converted_to_rfp_opportunity") {
    return { ok: false, error: "Use Convert to RFP so the record gets a name, an issuer and a line of business." };
  }
  const reviewed_by = DEMO_ACTOR_ID;
  const reason = String(formData.get("reason") ?? "").trim();

  try {
    reviewIntake(getDb(), { intake_event_id, review_outcome: outcome as (typeof INTAKE_REVIEW_OUTCOME)[number], reviewed_by, reason });
  } catch (error) {
    const message = (error as Error).message;
    return { ok: false, error: message.startsWith("close_reason_present") ? "Closing an intake event needs a reason. Say why it is not a fit." : message };
  }
  refresh(intake_event_id);
  return { ok: true, intake_event_id };
}

/** Review then convert, in that order, both attributed to the person who submitted the form. */
export async function convert(formData: FormData): Promise<ActionResult> {
  const intake_event_id = String(formData.get("intake_event_id") ?? "");
  const rfp_name = cleanLine(formData.get("rfp_name"));
  const issuer_name = cleanLine(formData.get("issuer_name"));
  const lob = String(formData.get("line_of_business") ?? "");
  const entity = String(formData.get("entity") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const converted_by = DEMO_ACTOR_ID;

  if (!rfp_name) return { ok: false, error: "Name the RFP." };
  if (!issuer_name) return { ok: false, error: "Name the issuer." };
  if (!LINE_OF_BUSINESS.includes(lob as LineOfBusiness)) return { ok: false, error: "Pick a line of business." };
  if (!reason) return { ok: false, error: "Say why this one is worth a record. It goes on the audit trail." };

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
    });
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
 * Import emails: .eml files a person saved from Outlook. Each lands as an unclassified intake
 * row; the classifier runs only when someone clicks Run classifier.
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

  const summary = await importEmails(getDb(), emails, { source_channel: channel as MailboxChannel, actor_id: DEMO_ACTOR_ID, actor_type: "user" });
  refresh();
  return { ok: true, imported: summary.imported, duplicates: summary.duplicates, failed: summary.failed, lines: resultLines(summary) };
}

/** Check mailbox: pull from the configured source (the folder today, Graph once Entra access exists). */
export async function checkMailbox(): Promise<MailboxActionResult> {
  const source = configuredMailboxSource();
  const status = source.status();
  const result = await pullMailbox(getDb(), source);
  if (!result.ok) return { ok: false, error: result.error, source: status.detail, ...EMPTY };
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
