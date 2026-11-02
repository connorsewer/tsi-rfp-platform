import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { intake_events, workflow_events } from "@/lib/domain/schema";
import { createIntakeEvent, intakeDetail } from "../intake";
import { importEmail, importEmails } from "./import";
import { htmlToText, parseEmail } from "./parse";
import { FolderMailboxSource, GRAPH_ENV, GraphMailboxSource, MailboxUnavailableError, configuredMailboxSource, pullMailbox } from "./sources";

/** Invented county and RFP (riverbend.example); not TSI data. */
const FIXTURE = fs.readFileSync(path.join(__dirname, "__fixtures__", "riverbend-rfp-notice.eml"));

/** A second, HTML-only message built here so each test can vary it. */
function htmlOnly({ messageId = "<aggregator-4471@bids.example>", subject = "Bid alert: Lakeshore Utility District RFP 88-2026", attachment = true } = {}): Buffer {
  const lines = [
    'From: "BidWatch Alerts" <alerts@bids.example>',
    "To: rfp-inbox@example.net",
    `Subject: ${subject}`,
    "Date: Tue, 15 Sep 2026 14:30:00 +0000",
    ...(messageId ? [`Message-ID: ${messageId}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    'Content-Type: text/html; charset="utf-8"',
    "",
    "<html><head><style>p{color:red}</style></head><body><p>Lakeshore Utility District posted <b>RFP 88-2026</b> for collection services.</p><p>Due Oct 30 &amp; questions by Oct 9.</p><img src=\"cid:logo1\"></body></html>",
    "--b1",
    "Content-Type: image/png",
    "Content-ID: <logo1>",
    "Content-Disposition: inline",
    "Content-Transfer-Encoding: base64",
    "",
    "iVBORw0KGgo=",
    ...(attachment
      ? ["--b1", "Content-Type: application/pdf", 'Content-Disposition: attachment; filename="../../RFP 88-2026.pdf"', "Content-Transfer-Encoding: base64", "", "JVBERi0xLjQKJSVFT0YK"]
      : []),
    "--b1--",
    "",
  ];
  return Buffer.from(lines.join("\r\n"));
}

let db: Db;
let scratch: string;

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "mailbox-test-"));
  // Staged attachments go to a throwaway directory, never the repo's data/ folder.
  process.env.INTAKE_STAGE_DIR = path.join(scratch, "stage");
  db = openDb(":memory:");
});

afterEach(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  delete process.env.MAILBOX_SOURCE;
});

describe("parseEmail", () => {
  it("reads sender, subject, date, Message-ID, the text body and the attachment", async () => {
    const email = await parseEmail(FIXTURE);
    expect(email.from).toEqual({ name: "Riverbend County Procurement", address: "procurement@riverbend.example" });
    expect(email.subject).toBe("RFP 2026-117 Delinquent Account Collection Services: Notice of Solicitation");
    expect(email.date).toBe("2026-09-14T14:12:00.000Z");
    expect(email.message_id).toBe("<rfp-2026-117.notice.1@riverbend.example>");
    expect(email.body_source).toBe("text");
    expect(email.body).toContain("Proposals are due October 20, 2026 at 2:00 PM Central.");
    expect(email.attachments).toHaveLength(1);
    expect(email.attachments[0].filename).toBe("RFP 2026-117 Scope Summary.txt");
    expect(email.attachments[0].content.toString("utf8")).toContain("delinquent utility and parking accounts");
  });

  it("falls back to stripped HTML, drops inline images and strips paths from attachment names", async () => {
    const email = await parseEmail(htmlOnly());
    expect(email.body_source).toBe("html");
    expect(email.body).toBe("Lakeshore Utility District posted RFP 88-2026 for collection services.\nDue Oct 30 & questions by Oct 9.");
    expect(email.attachments.map((a) => a.filename)).toEqual(["RFP 88-2026.pdf"]);
  });

  it("refuses a file that is not an email", async () => {
    await expect(parseEmail(Buffer.from(""))).rejects.toThrow(/empty/);
    await expect(parseEmail(Buffer.from("just some words\nno headers here\n"))).rejects.toThrow(/does not read as an email/);
  });

  it("turns list and entity markup into text", () => {
    expect(htmlToText("<ul><li>One</li><li>Two&nbsp;&#8211; three</li></ul>")).toBe("- One\n- Two – three");
  });
});

describe("importEmail", () => {
  it("creates an unclassified shared-mailbox intake event with the body as notes and the attachment staged", async () => {
    const result = await importEmail(db, FIXTURE);
    expect(result.status).toBe("imported");
    if (result.status !== "imported") return;

    const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, result.intake_event_id)).get()!;
    expect(row).toMatchObject({
      source_channel: "shared_mailbox",
      source_name: "Shared RFP mailbox",
      sender_name: "Riverbend County Procurement",
      sender_email: "procurement@riverbend.example",
      subject_line: "RFP 2026-117 Delinquent Account Collection Services: Notice of Solicitation",
      received_datetime: "2026-09-14T14:12:00.000Z",
      raw_message_reference: "<rfp-2026-117.notice.1@riverbend.example>",
      state: "received",
      classification: "unclassified",
      ai_run_id: null,
    });

    const detail = intakeDetail(db, result.intake_event_id);
    expect(detail.notes).toContain("Riverbend County invites proposals");
    expect(detail.files).toEqual([expect.objectContaining({ original_filename: "RFP 2026-117 Scope Summary.txt", source_type: "email_attachment" })]);
    expect(detail.files[0].path.startsWith(path.join(scratch, "stage"))).toBe(true);
    expect(fs.existsSync(detail.files[0].path)).toBe(true);

    const created = db.select().from(workflow_events).where(and(eq(workflow_events.intake_event_id, result.intake_event_id), eq(workflow_events.event_type, "intake_event.created"))).get()!;
    expect(created).toMatchObject({ actor_type: "system", actor_id: "intake.importEmail" });
    // Nothing classified it: no classification event, no model run.
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "intake_event.classified")).all()).toEqual([]);
  });

  it("skips an email whose Message-ID was already imported and reports it as a duplicate", async () => {
    const first = await importEmail(db, FIXTURE);
    const again = await importEmail(db, FIXTURE);
    expect(again).toEqual({
      status: "duplicate",
      message_reference: "<rfp-2026-117.notice.1@riverbend.example>",
      existing_intake_event_id: first.status === "imported" ? first.intake_event_id : "",
      subject: "RFP 2026-117 Delinquent Account Collection Services: Notice of Solicitation",
    });
    expect(db.select().from(intake_events).all()).toHaveLength(1);
  });

  it("keys a message with no Message-ID by its bytes", async () => {
    const bytes = htmlOnly({ messageId: "" });
    const first = await importEmail(db, bytes);
    expect(first.status === "imported" && first.message_reference).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect((await importEmail(db, bytes)).status).toBe("duplicate");
  });

  it("files an aggregator email under aggregator_email when the caller says so", async () => {
    const result = await importEmail(db, htmlOnly(), { source_channel: "aggregator_email", actor_id: "nikki.parker", actor_type: "user" });
    const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, result.status === "imported" ? result.intake_event_id : "")).get()!;
    expect(row.source_channel).toBe("aggregator_email");
    expect(row.source_name).toBeNull();
  });

  it("still runs duplicate-candidate detection like manual intake", async () => {
    const manual = createIntakeEvent(db, {
      source_channel: "manual_upload",
      subject: "RFP 2026-117 Delinquent Account Collection Services: notice of solicitation",
      received_datetime: "2026-09-10T10:00:00.000Z",
    });
    const result = await importEmail(db, FIXTURE);
    expect(result.status === "imported" && result.duplicate_candidate_count).toBe(1);
    const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, result.status === "imported" ? result.intake_event_id : "")).get()!;
    expect(row.duplicate_of_intake_event_id).toBe(manual.intake_event_id);
    expect(row.classification).toBe("duplicate_candidate");
  });

  it("imports a batch, counting imported, duplicate and failed", async () => {
    const summary = await importEmails(db, [
      { name: "a.eml", bytes: FIXTURE },
      { name: "b.eml", bytes: FIXTURE },
      { name: "c.eml", bytes: Buffer.from("not an email\n") },
      { name: "d.eml", bytes: htmlOnly() },
    ]);
    expect([summary.imported, summary.duplicates, summary.failed]).toEqual([2, 1, 1]);
    expect(summary.results.map((r) => [r.name, r.status])).toEqual([
      ["a.eml", "imported"],
      ["b.eml", "duplicate"],
      ["c.eml", "failed"],
      ["d.eml", "imported"],
    ]);
  });
});

describe("FolderMailboxSource", () => {
  it("reads *.eml, imports them, moves what it read to processed/ and leaves failures in place", async () => {
    const inbox = path.join(scratch, "mailbox", "inbox");
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, "01 riverbend.eml"), FIXTURE);
    fs.writeFileSync(path.join(inbox, "02 riverbend again.EML"), FIXTURE);
    fs.writeFileSync(path.join(inbox, "03 broken.eml"), "no headers at all\n");
    fs.writeFileSync(path.join(inbox, "notes.txt"), "not a message");

    const source = new FolderMailboxSource(inbox);
    expect(source.status()).toEqual({ kind: "folder", ready: true, detail: `Reads .eml files from ${inbox}`, env: ["MAILBOX_DIR"] });

    const pull = await pullMailbox(db, source);
    expect(pull.ok).toBe(true);
    if (!pull.ok) return;
    expect([pull.imported, pull.duplicates, pull.failed]).toEqual([1, 1, 1]);

    expect(fs.readdirSync(inbox).sort()).toEqual(["03 broken.eml", "notes.txt"]);
    expect(fs.readdirSync(path.join(scratch, "mailbox", "processed")).sort()).toEqual(["01 riverbend.eml", "02 riverbend again.EML"]);

    // A second check finds only the failure again; nothing is imported twice.
    const second = await pullMailbox(db, source);
    expect(second.ok && [second.imported, second.duplicates, second.failed]).toEqual([0, 0, 1]);
    expect(db.select().from(intake_events).all()).toHaveLength(1);
  });

  it("creates an empty inbox on first check and keeps a same-named processed file", async () => {
    const inbox = path.join(scratch, "fresh", "inbox");
    const source = new FolderMailboxSource(inbox);
    const empty = await pullMailbox(db, source);
    expect(empty.ok && empty.results).toEqual([]);
    expect(fs.existsSync(inbox)).toBe(true);

    fs.writeFileSync(path.join(inbox, "notice.eml"), FIXTURE);
    await pullMailbox(db, source);
    fs.writeFileSync(path.join(inbox, "notice.eml"), htmlOnly());
    await pullMailbox(db, source);
    expect(fs.readdirSync(path.join(scratch, "fresh", "processed"))).toHaveLength(2);
  });

  it("uses MAILBOX_DIR when it's set", () => {
    process.env.MAILBOX_DIR = path.join(scratch, "elsewhere");
    try {
      expect(new FolderMailboxSource().dir).toBe(path.join(scratch, "elsewhere"));
    } finally {
      delete process.env.MAILBOX_DIR;
    }
    expect(new FolderMailboxSource().dir).toBe(path.join("data", "mailbox", "inbox"));
  });
});

describe("GraphMailboxSource", () => {
  it("reports that it connects after Entra access, names its env vars, and reads nothing", async () => {
    const source = new GraphMailboxSource();
    expect(source.status()).toEqual({ kind: "graph", ready: false, detail: "Connects after Entra access is granted", env: [...GRAPH_ENV] });
    await expect(source.fetch()).rejects.toThrow(MailboxUnavailableError);
    expect(await pullMailbox(db, source)).toEqual({ ok: false, error: "Connects after Entra access is granted" });
  });

  it("is chosen by MAILBOX_SOURCE=graph; the folder is the default", () => {
    expect(configuredMailboxSource().kind).toBe("folder");
    process.env.MAILBOX_SOURCE = "graph";
    expect(configuredMailboxSource().kind).toBe("graph");
  });
});
