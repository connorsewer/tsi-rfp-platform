import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { importEmail, summarize, type ImportEmailOptions, type ImportSummary } from "./import";

/**
 * The real feed is the shared mailbox through Microsoft Graph, which needs an Entra app TSI has not
 * granted yet; a folder of .eml files stands in behind the same interface. Nothing here sends mail.
 */

export interface MailboxMessage {
  /** A filename for the folder, a Graph message id later. */
  id: string;
  name: string;
  bytes: Buffer;
}

export interface MailboxSourceStatus {
  kind: "folder" | "graph";
  ready: boolean;
  detail: string;
  /** Names only, never values. */
  env: string[];
}

export interface MailboxSource {
  readonly kind: "folder" | "graph";
  status(): MailboxSourceStatus;
  fetch(): Promise<MailboxMessage[]>;
  markProcessed(message: MailboxMessage): Promise<void>;
}

export class MailboxUnavailableError extends Error {}

const DEFAULT_MAILBOX_DIR = path.join("data", "mailbox", "inbox");

/** So one click stays a short request. */
const MAX_PER_CHECK = 100;

/** MAILBOX_DIR, default data/mailbox/inbox. Read files move to `processed/`; a failed one stays; nothing is deleted. */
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

export const GRAPH_ENV = ["MS_GRAPH_TENANT_ID", "MS_GRAPH_CLIENT_ID", "MS_GRAPH_CLIENT_SECRET", "MS_GRAPH_MAILBOX"] as const;
const GRAPH_NOT_CONNECTED = "Connects after Entra access is granted";

/** The seam for the real feed once Entra access with Mail.Read exists. It has no network code until then. */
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

export function configuredMailboxSource(): MailboxSource {
  return process.env.MAILBOX_SOURCE === "graph" ? new GraphMailboxSource() : new FolderMailboxSource();
}

export type PullResult = ({ ok: true; warnings: string[] } & ImportSummary) | { ok: false; error: string };

/** A failed message stays where it is and is counted as failed. */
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
