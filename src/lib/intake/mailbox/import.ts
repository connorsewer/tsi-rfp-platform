import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import type * as E from "@/lib/domain/enums";
import { createIntakeEvent, findDuplicateCandidates } from "../intake";
import { MAILBOX_CHANNELS, type MailboxChannel } from "./channels";
import { parseEmail } from "./parse";

/**
 * Nikki's sourcing stage: an email in the shared RFP mailbox becomes an intake event, the
 * same row a person would type into New intake. Nothing is classified here; the row lands
 * unclassified and the person runs the classifier as today. Deterministic duplicate
 * detection (subject, issuer, file checksum) runs exactly as it does for manual intake.
 */

export { MAILBOX_CHANNELS, type MailboxChannel };

// The channel list is a subset of the shared enum; this fails to compile if it ever isn't.
const _channelsAreIntakeChannels: readonly (typeof E.INTAKE_SOURCE_CHANNEL)[number][] = MAILBOX_CHANNELS;
void _channelsAreIntakeChannels;

export interface ImportEmailOptions {
  /** "shared_mailbox" unless the caller says the email came from a bid aggregator. */
  source_channel?: MailboxChannel;
  source_name?: string | null;
  actor_id?: string;
  actor_type?: (typeof E.ACTOR_TYPE)[number];
}

export type ImportEmailResult =
  | {
      status: "imported";
      intake_event_id: string;
      subject: string | null;
      message_reference: string;
      attachment_count: number;
      /** Earlier intake events this one may repeat (flagged on the row, nothing closed). */
      duplicate_candidate_count: number;
    }
  | { status: "duplicate"; message_reference: string; existing_intake_event_id: string; subject: string | null }
  | { status: "failed"; error: string };

/** The body is classifier input and lives in event metadata; a long thread is cut here. */
export const NOTES_MAX_CHARS = 20_000;

const SOURCE_NAME: Record<MailboxChannel, string | null> = {
  shared_mailbox: "Shared RFP mailbox",
  aggregator_email: null,
};

/**
 * One email into intake. The Message-ID goes in `raw_message_reference`, and an email whose
 * Message-ID is already there is skipped as a duplicate, so the same mailbox can be read
 * twice safely. A message with no Message-ID is keyed by the sha256 of its bytes instead.
 * A file that isn't an email comes back as `failed` rather than throwing.
 */
export async function importEmail(db: Db, bytes: Buffer | Uint8Array, options: ImportEmailOptions = {}): Promise<ImportEmailResult> {
  let parsed;
  try {
    parsed = await parseEmail(bytes);
  } catch (err) {
    return { status: "failed", error: (err as Error).message };
  }

  const message_reference = parsed.message_id ?? `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
  const existing = db
    .select({ id: intake_events.intake_event_id, subject: intake_events.subject_line })
    .from(intake_events)
    .where(eq(intake_events.raw_message_reference, message_reference))
    .get();
  if (existing) return { status: "duplicate", message_reference, existing_intake_event_id: existing.id, subject: existing.subject };

  const channel = options.source_channel ?? "shared_mailbox";
  const notes = parsed.body.length > NOTES_MAX_CHARS ? `${parsed.body.slice(0, NOTES_MAX_CHARS)}\n[The rest of the message was cut.]` : parsed.body;

  try {
    const row = createIntakeEvent(db, {
      source_channel: channel,
      source_name: options.source_name ?? SOURCE_NAME[channel],
      sender: { name: parsed.from.name, email: parsed.from.address },
      subject: parsed.subject,
      raw_message_reference: message_reference,
      notes: notes || null,
      files: parsed.attachments.map((a) => ({ original_filename: a.filename, buffer: a.content, source_type: "email_attachment" as const })),
      received_datetime: parsed.date ?? undefined,
      actor_id: options.actor_id ?? "intake.importEmail",
      actor_type: options.actor_type ?? "system",
    });
    const candidates = findDuplicateCandidates(db, row.intake_event_id);
    return {
      status: "imported",
      intake_event_id: row.intake_event_id,
      subject: row.subject_line,
      message_reference,
      attachment_count: parsed.attachments.length,
      duplicate_candidate_count: candidates.length,
    };
  } catch (err) {
    return { status: "failed", error: (err as Error).message };
  }
}

export interface ImportSummary {
  imported: number;
  duplicates: number;
  failed: number;
  results: Array<{ name: string } & ImportEmailResult>;
}

export function summarize(results: ImportSummary["results"]): ImportSummary {
  return {
    imported: results.filter((r) => r.status === "imported").length,
    duplicates: results.filter((r) => r.status === "duplicate").length,
    failed: results.filter((r) => r.status === "failed").length,
    results,
  };
}

/** Several emails in order; one bad file never stops the rest. */
export async function importEmails(db: Db, emails: Array<{ name: string; bytes: Buffer | Uint8Array }>, options: ImportEmailOptions = {}): Promise<ImportSummary> {
  const results: ImportSummary["results"] = [];
  for (const email of emails) results.push({ name: email.name, ...(await importEmail(db, email.bytes, options)) });
  return summarize(results);
}
