import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { importEmail, summarize, type ImportEmailOptions, type ImportSummary } from "./import";

/**
 * Where the mailbox feed reads from. The real feed is the shared RFP mailbox through
 * Microsoft Graph, which needs an Entra app registration TSI hasn't granted yet. Until then
 * a folder of .eml files stands in (save a message from Outlook, drop it in the folder).
 * Both sit behind one interface so the Graph source replaces the folder without touching
 * intake. Nothing here sends mail or changes the mailbox beyond marking what was read.
 */

export interface MailboxMessage {
  /** Stable within the source: a filename for the folder, a Graph message id later. */
  id: string;
  /** What a person recognises in a report. */
  name: string;
  bytes: Buffer;
}

export interface MailboxSourceStatus {
  kind: "folder" | "graph";
  /** False when the source can't be read yet (Graph before Entra access). */
  ready: boolean;
  /** One line for the page: where it reads, or why it can't. */
  detail: string;
  /** Env var names the source reads. Names only, never values. */
  env: string[];
}

export interface MailboxSource {
  readonly kind: "folder" | "graph";
  status(): MailboxSourceStatus;
  /** Messages waiting to be read, oldest name first. */
  fetch(): Promise<MailboxMessage[]>;
  /** After a message is imported or found to be a duplicate, so the next check skips it. */
  markProcessed(message: MailboxMessage): Promise<void>;
}

export class MailboxUnavailableError extends Error {}

export const DEFAULT_MAILBOX_DIR = path.join("data", "mailbox", "inbox");

/** At most this many messages per check, so one click stays a short request. */
export const MAX_PER_CHECK = 100;

/**
 * Reads `*.eml` from a folder (MAILBOX_DIR, default data/mailbox/inbox) and moves each one it
 * has read into a `processed/` folder beside it. A message that fails to import stays in the
 * inbox so a person can look at it; nothing is deleted.
 */
export class FolderMailboxSource implements MailboxSource {
  readonly kind = "folder" as const;
  readonly dir: string;
  readonly processedDir: string;

  constructor(dir: string = process.env.MAILBOX_DIR || DEFAULT_MAILBOX_DIR) {
    this.dir = dir;
    this.processedDir = path.join(path.dirname(path.resolve(dir)), "processed");
  }

  status(): MailboxSourceStatus {
    return { kind: "folder", ready: true, detail: `Reads .eml files from ${this.dir}`, env: ["MAILBOX_DIR"] };
  }

  async fetch(): Promise<MailboxMessage[]> {
    fs.mkdirSync(this.dir, { recursive: true });
    return fs
      .readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".eml"))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MAX_PER_CHECK)
      .map((name) => ({ id: name, name, bytes: fs.readFileSync(path.join(this.dir, name)) }));
  }

  async markProcessed(message: MailboxMessage): Promise<void> {
    fs.mkdirSync(this.processedDir, { recursive: true });
    const from = path.join(this.dir, message.id);
    let to = path.join(this.processedDir, message.id);
    if (fs.existsSync(to)) {
      const ext = path.extname(message.id);
      to = path.join(this.processedDir, `${path.basename(message.id, ext)}-${Date.now()}${ext}`);
    }
    try {
      fs.renameSync(from, to);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
      fs.copyFileSync(from, to);
      fs.unlinkSync(from);
    }
  }
}

/** What the Graph source will read once it's connected. Names only. */
export const GRAPH_ENV = ["MS_GRAPH_TENANT_ID", "MS_GRAPH_CLIENT_ID", "MS_GRAPH_CLIENT_SECRET", "MS_GRAPH_MAILBOX"] as const;
export const GRAPH_NOT_CONNECTED = "Connects after Entra access is granted";

/**
 * The seam for the real feed. Once TSI grants an Entra app registration with Mail.Read on
 * the shared mailbox, this lists unread messages in MS_GRAPH_MAILBOX, fetches each as MIME
 * (`/messages/{id}/$value`, which `parseEmail` already reads) and marks it read or moves
 * it to a folder in markProcessed. Until then it reports why it can't, and has no network code.
 */
export class GraphMailboxSource implements MailboxSource {
  readonly kind = "graph" as const;

  status(): MailboxSourceStatus {
    return { kind: "graph", ready: false, detail: GRAPH_NOT_CONNECTED, env: [...GRAPH_ENV] };
  }

  async fetch(): Promise<MailboxMessage[]> {
    throw new MailboxUnavailableError(`${GRAPH_NOT_CONNECTED}. It will read ${GRAPH_ENV.join(", ")}.`);
  }

  async markProcessed(): Promise<void> {
    throw new MailboxUnavailableError(GRAPH_NOT_CONNECTED);
  }
}

/** MAILBOX_SOURCE=graph selects the Graph seam; anything else, the folder. */
export function configuredMailboxSource(): MailboxSource {
  return process.env.MAILBOX_SOURCE === "graph" ? new GraphMailboxSource() : new FolderMailboxSource();
}

export type PullResult = ({ ok: true; warnings: string[] } & ImportSummary) | { ok: false; error: string };

/**
 * Read what's waiting, import each message, and mark imported and duplicate messages as
 * processed. A failed message stays where it is and is counted as failed.
 */
export async function pullMailbox(db: Db, source: MailboxSource, options: ImportEmailOptions = {}): Promise<PullResult> {
  const status = source.status();
  if (!status.ready) return { ok: false, error: status.detail };

  let messages: MailboxMessage[];
  try {
    messages = await source.fetch();
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }

  const results: ImportSummary["results"] = [];
  const warnings: string[] = [];
  for (const message of messages) {
    const result = await importEmail(db, message.bytes, options);
    results.push({ name: message.name, ...result });
    if (result.status === "failed") continue;
    try {
      await source.markProcessed(message);
    } catch (err) {
      // It will be read again next time; the Message-ID check makes that a duplicate, not a second row.
      warnings.push(`${message.name} was read but not moved out of the inbox: ${(err as Error).message}`);
    }
  }
  return { ok: true, ...summarize(results), warnings };
}
