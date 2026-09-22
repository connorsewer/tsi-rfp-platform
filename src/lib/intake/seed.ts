import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { createIntakeEvent, type CreateIntakeEventInput, type IntakeEventRow } from "./intake";

/**
 * WO-command-center item 2: seed the queue on first load so it shows a mix —
 * three real solicitations, one resend that is an obvious duplicate candidate,
 * and one newsletter that is an obvious non-fit. Labelled demo data, and
 * idempotent: rehearsing the demo twice must not double the queue.
 */

export const DEMO_SOURCE_NAME = "Demo data";

const HOURS = 3_600_000;

type Seed = Omit<CreateIntakeEventInput, "received_datetime" | "demo" | "source_name"> & { hours_ago: number };

const SEEDS: Seed[] = [
  {
    hours_ago: 52,
    source_channel: "portal_notification",
    subject: "RFP 26-26 Collections Services – notice to bidders",
    sender: { name: "Saskatchewan Government Insurance", email: "procurement@sgi.example.ca" },
    portal: { name: "SaskTenders", url: "https://sasktenders.example.ca/26-26" },
    notes: "Portal notice for collections services in Saskatchewan. Package available to registered bidders.",
  },
  {
    hours_ago: 26,
    source_channel: "shared_mailbox",
    subject: "RE: RFP 26-26 Collections Services — Notice to Bidders",
    sender: { name: "Saskatchewan Government Insurance", email: "procurement@sgi.example.ca" },
    notes: "Same notice forwarded again by the buyer. Likely a resend of the portal notification.",
  },
  {
    hours_ago: 20,
    source_channel: "direct_employee_email",
    subject: "Unity Health primary and secondary bad debt RFP – questionnaire attached",
    sender: { name: "Unity Health", email: "supplychain@unityhealth.example.org" },
    notes: "Bad debt RFP for a health system. Questionnaire workbook attached to the original email.",
  },
  {
    hours_ago: 9,
    source_channel: "aggregator_email",
    subject: "Denver Health RFP No. 1190 accounts receivable outsourcing",
    sender: { name: "Denver Health", email: "purchasing@denverhealth.example.org" },
    portal: { name: "Bonfire", url: "https://denverhealth.bonfirehub.example.com/1190" },
    notes: "AR outsourcing solicitation with attachments F, G and I. Deadline is tight.",
  },
  {
    hours_ago: 4,
    source_channel: "aggregator_email",
    subject: "5 collections marketing trends you cannot ignore in 2026 — free webinar",
    sender: { name: "Receivables Weekly", email: "news@receivablesweekly.example.com" },
    notes: "Marketing newsletter. No solicitation, no buyer, no deadline.",
  },
];

/** Inserts anything missing and returns every demo row, oldest first. */
export function seedIntakeQueue(db: Db, opts: { actor_id?: string; now?: Date } = {}): IntakeEventRow[] {
  const now = opts.now ?? new Date();
  const existing = db.select().from(intake_events).where(eq(intake_events.source_name, DEMO_SOURCE_NAME)).all();
  const bySubject = new Map(existing.map((r) => [r.subject_line, r] as const));

  const rows: IntakeEventRow[] = [];
  for (const seed of SEEDS) {
    const already = bySubject.get(seed.subject ?? null);
    if (already) {
      rows.push(already);
      continue;
    }
    const { hours_ago, ...rest } = seed;
    rows.push(
      createIntakeEvent(db, {
        ...rest,
        source_name: DEMO_SOURCE_NAME,
        received_datetime: new Date(now.getTime() - hours_ago * HOURS).toISOString(),
        actor_id: opts.actor_id ?? "intake.seedIntakeQueue",
        actor_type: "system",
        demo: true,
      }),
    );
  }
  return rows.sort((a, b) => a.received_datetime.localeCompare(b.received_datetime));
}
