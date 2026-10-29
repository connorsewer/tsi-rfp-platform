import PostalMime, { type Address, type Attachment } from "postal-mime";
import { safeFilename } from "@/lib/ingest/filename";

/**
 * RFC 822 / MIME parsing for the mailbox feed. The message is untrusted text: nothing
 * here follows a link or runs anything, it only reads headers, a body and attachments.
 */

export interface ParsedAttachment {
  filename: string;
  mime_type: string;
  content: Buffer;
}

export interface ParsedEmail {
  from: { name: string | null; address: string | null };
  subject: string | null;
  /** ISO 8601 from the Date header; null when the header is missing or unreadable. */
  date: string | null;
  /** As sent, angle brackets included ("<abc@example.com>"); null when the header is missing. */
  message_id: string | null;
  /** Plain-text body, or the HTML body with its markup stripped when no text part exists. */
  body: string;
  body_source: "text" | "html" | "none";
  attachments: ParsedAttachment[];
}

const EXT_BY_MIME: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-excel": ".xls",
  "application/zip": ".zip",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/html": ".html",
  "message/rfc822": ".eml",
  "image/png": ".png",
  "image/jpeg": ".jpg",
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Markup out, paragraph breaks kept. Good enough for a notice; not a renderer. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|table|blockquote)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
      if (code[0] === "#") {
        const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mailbox(address: Address | undefined): { name: string | null; address: string | null } {
  if (!address) return { name: null, address: null };
  const first = address.group ? address.group[0] : address;
  return { name: first?.name?.trim() || null, address: first?.address?.trim().toLowerCase() || null };
}

function isoDate(value: string | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toBuffer(content: Attachment["content"]): Buffer {
  if (typeof content === "string") return Buffer.from(content, "utf8");
  return Buffer.from(content instanceof ArrayBuffer ? new Uint8Array(content) : content);
}

/**
 * Attachments a person would call files. An image embedded in the HTML body (inline, with a
 * Content-ID: logos, signatures) is part of the message, not the package, so it's dropped.
 * Names lose any path, and a repeated name gets " (2)" so no file overwrites another.
 */
function files(attachments: Attachment[]): ParsedAttachment[] {
  const out: ParsedAttachment[] = [];
  const seen = new Set<string>();
  attachments.forEach((a, i) => {
    if (a.disposition !== "attachment" && a.contentId && a.mimeType.startsWith("image/")) return;
    let name = a.filename ? safeFilename(a.filename) : `attachment-${i + 1}${EXT_BY_MIME[a.mimeType] ?? ""}`;
    if (seen.has(name.toLowerCase())) {
      const dot = name.lastIndexOf(".");
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
      let n = 2;
      while (seen.has(`${stem} (${n})${ext}`.toLowerCase())) n++;
      name = `${stem} (${n})${ext}`;
    }
    seen.add(name.toLowerCase());
    out.push({ filename: name, mime_type: a.mimeType, content: toBuffer(a.content) });
  });
  return out;
}

export async function parseEmail(bytes: Buffer | Uint8Array | ArrayBuffer): Promise<ParsedEmail> {
  const raw = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  if (raw.byteLength === 0) throw new Error("The file is empty.");
  const email = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });

  const text = email.text?.trim() ?? "";
  const html = email.html ? htmlToText(email.html) : "";
  // Without any of these headers it's some other file with an .eml name, not a message.
  if (!email.from && !email.subject && !email.messageId && !email.date) {
    throw new Error("This does not read as an email: no sender, subject, date or Message-ID.");
  }

  return {
    from: mailbox(email.from),
    subject: email.subject?.replace(/\s+/g, " ").trim() || null,
    date: isoDate(email.date),
    message_id: email.messageId?.trim() || null,
    body: text || html,
    body_source: text ? "text" : html ? "html" : "none",
    attachments: files(email.attachments),
  };
}
