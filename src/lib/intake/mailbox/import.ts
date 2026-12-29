import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import type * as E from "@/lib/domain/enums";
import { createIntakeEvent, flagDuplicates } from "../intake";
import { MAILBOX_CHANNELS, type MailboxChannel } from "./channels";
import { parseEmail } from "./parse";

/** An email in the shared RFP mailbox becomes an unclassified intake event, with the same duplicate checks as manual intake. */

export { MAILBOX_CHANNELS, type MailboxChannel };

// The channel list is a subset of the shared enum; this fails to compile if it ever isn't.
const _channelsAreIntakeChannels: readonly (typeof E.INTAKE_SOURCE_CHANNEL)[number][] = MAILBOX_CHANNELS;
void _channelsAreIntakeChannels;

export interface ImportEmailOptions {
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
      duplicate_candidate_count: number;
    }
  | { status: "duplicate"; message_reference: string; existing_intake_event_id: string; subject: string | null }
  | { status: "failed"; error: string };

/** A long thread is cut here. */
const NOTES_MAX_CHARS = 20_000;

const SOURCE_NAME: Record<MailboxChannel, string | null> = {
  shared_mailbox: "Shared RFP mailbox",
  aggregator_email: null,
};

/**
 * An email already imported (same Message-ID, or sha256 of its bytes when it has none) is skipped,
 * so a mailbox can be read twice safely. A file that is not an email comes back `failed`.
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
    const candidates = flagDuplicates(db, row.intake_event_id);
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

/** One bad file never stops the rest. */
export async function importEmails(db: Db, emails: Array<{ name: string; bytes: Buffer | Uint8Array }>, options: ImportEmailOptions = {}): Promise<ImportSummary> {
  const results: ImportSummary["results"] = [];
  for (const email of emails) results.push({ name: email.name, ...(await importEmail(db, email.bytes, options)) });
  return summarize(results);
}
