import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { CrmAdapter, CrmNoteModule } from "@/lib/crm/adapter";
import { crmCreateBlocked } from "@/lib/crm/create";
import { crmWriteStarted } from "@/lib/crm/write-back";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { people, rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { siteUrl } from "@/lib/email/mailer";
import { monthDayYear } from "@/lib/format/date";
import { isClosed } from "@/lib/rfp/lifecycle";
import { operatorEmails, operatorWho } from "@/lib/shell/operator";
import { actorName } from "@/lib/shell/people";
import { teamZone } from "@/lib/time/zone";
import { cleanedIn } from "./outside";
import { goNoGoVersion, latestGoNoGo, type GoNoGoVersion } from "./store";
import { citeText, summaryWords, type Row, type SummaryWords } from "./words";

/**
 * D-179. The go/no-go summary as a note on the RFP's CRM record, and on its deal when a person
 * ticks it. A note is appended: it holds nothing and overwrites nothing, so no CRM field or
 * workflow moves. It goes only after a person sees the exact text and presses, never on a timer,
 * and every stop that holds write-back holds it too: the switch in Settings and CRM_WRITE=off,
 * no person's first write yet, and the D-161 hold when the RFP and the app's copy of the CRM name
 * different records. The text is plain, cut to a few thousand characters, and carries the app's
 * own address for the summary, which asks for a sign-in. Never a review link or its token.
 */

export const NOTE_ADDED = "crm.note_added" as const;
/** Long enough for the whole summary most of the time; past it the note ends by pointing at the app. */
export const NOTE_MAX = 3000;

export interface NoteTargets {
  record_id: string;
  deal_id: string | null;
}

/** The records a note may go to, or why none may, in a sentence. Reads only. */
export function goNoGoNoteTargets(db: Db, rfp_id: string, env: Record<string, string | undefined> = process.env): { ok: true; targets: NoteTargets } | { ok: false; message: string } {
  const rfp = db
    .select({ state: rfp_opportunities.lifecycle_state, record: rfp_opportunities.zoho_rfp_record_id, deal: rfp_opportunities.zoho_deal_id })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();
  if (!rfp) return { ok: false, message: "There's no RFP with that id." };
  if (isClosed(rfp.state)) return { ok: false, message: "This RFP is closed, so nothing more goes to its CRM record." };
  const blocked = crmCreateBlocked(db, env);
  if (blocked) return { ok: false, message: blocked.replace("nothing is added to it", "no note is added") };
  if (!crmWriteStarted(db)) {
    // The first write is an operator's (`runCrmWrite`), named as Settings › CRM names them (`operatorWhoCan`).
    const list = operatorEmails(env.OPERATOR_EMAILS);
    return { ok: false, message: `Nothing goes to the CRM until ${list ? operatorWho(db, list) : "a super admin"} makes the first write from Settings › CRM.` };
  }
  const linked = db.select({ id: zoho_rfp_records.zoho_record_id }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).all();
  if (!rfp.record && !linked.length) return { ok: false, message: "This RFP isn't tied to a CRM record yet." };
  // D-161: the link is stored twice; when the copies disagree, nothing goes to the record until a person relinks it.
  if (!rfp.record || linked.length !== 1 || linked[0]!.id !== rfp.record)
    return { ok: false, message: "The RFP and the app's copy of the CRM disagree on which record this is. Nothing is written to it until a person relinks the RFP." };
  return { ok: true, targets: { record_id: rfp.record, deal_id: rfp.deal || null } };
}

const rowText = (r: Row) => `- ${r.label}: ${r.value}${r.note ? ` (${r.note})` : ""}${r.cites.length ? ` [${r.cites.map(citeText).join("; ")}]` : ""}`;

/** The note's words, plain text, from the same sentences the page and the Word file use. */
export function goNoGoNoteText(w: SummaryWords, input: { url: string | null; made_on: string }): { title: string; body: string } {
  const lines: string[] = [`${w.title}`, w.about, "", w.headline, ...(w.sub ? [w.sub] : []), ...w.conditions.map((c) => `- ${c}`), ...(w.rationale ? [`"${w.rationale}"`] : [])];
  if (w.team.length) lines.push("", "From the team", ...w.team.map((n) => `- ${n.text} (${n.who})`));
  if (w.glance.length) lines.push("", "At a glance", ...w.glance.map(rowText));
  for (const p of w.parts) {
    const nothing = !p.rows.length && !p.lines.length && !p.items.length;
    if (nothing && !p.empty) continue;
    lines.push("", p.lead ? `${p.title}: ${p.lead}` : p.title);
    if (nothing) lines.push(p.empty);
    lines.push(...p.rows.map(rowText), ...p.lines.map((l) => `- ${l.kind}: ${l.text}${l.cites.length ? ` [${l.cites.map(citeText).join("; ")}]` : ""}`), ...p.items.map((i) => `- ${i}`));
  }
  lines.push("", ...(w.stale ? [w.stale] : []), ...w.footer);
  const tail = input.url ? `See the summary in the app: ${input.url}` : "See the summary in the app.";
  let body = [...lines, "", tail].join("\n");
  if (body.length > NOTE_MAX) {
    const keep: string[] = [];
    let size = 0;
    const CUT = "The rest is cut here to keep the note short.";
    // What follows the kept lines: a blank line, the cut line and the tail, each after a newline.
    const room = NOTE_MAX - (CUT.length + tail.length + 3);
    for (const l of lines) {
      if (size + l.length + 1 > room) break;
      keep.push(l);
      size += l.length + 1;
    }
    body = [...keep, "", CUT, tail].join("\n");
  }
  return { title: `Go/no-go summary, ${input.made_on}`, body };
}

export interface NotePreview {
  version: GoNoGoVersion;
  targets: NoteTargets;
  title: string;
  body: string;
  /** "The CRM has the Oct 7 summary; this adds the Oct 9 one." */
  before: string | null;
}

/** What pressing would add, exactly, and where. Reads only. */
export function previewGoNoGoNote(db: Db, input: { rfp_id: string; sequence?: number; env?: Record<string, string | undefined> }): { ok: true; preview: NotePreview } | { ok: false; message: string } {
  const where = goNoGoNoteTargets(db, input.rfp_id, input.env);
  if (!where.ok) return where;
  const version = input.sequence == null ? latestGoNoGo(db, input.rfp_id) : goNoGoVersion(db, input.rfp_id, input.sequence);
  if (!version) return { ok: false, message: "Make the summary first. A note carries one version of it." };
  const zone = teamZone();
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const words = summaryWords(cleanedIn(version.summary), { at: version.made_at, by: version.made_by }, (id) => actorName(id, roster), zone);
  const base = siteUrl(input.env);
  const made_on = monthDayYear(version.made_at, zone);
  const note = goNoGoNoteText(words, { url: base ? `${base}/rfps/${input.rfp_id}/decision/summary` : null, made_on });
  const last = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, NOTE_ADDED)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const lastOn = (last?.metadata as { made_at?: string } | undefined)?.made_at;
  const before = lastOn ? `The CRM has the ${monthDayYear(lastOn, zone)} summary; this adds the ${made_on} one.` : null;
  return { ok: true, preview: { version, targets: where.targets, ...note, before } };
}

export type NoteAdded = { ok: true; message: string; notes: Array<{ module: CrmNoteModule; id: string }> } | { ok: false; message: string };

/**
 * Adds the note after a person pressed: to the RFP's record, and to its deal when `deal` is ticked.
 * One `crm.note_added` event records the version's hash, the modules and the CRM's note ids, never
 * the text. A deal the CRM refuses after the record took its note is said, not hidden.
 */
export async function addGoNoGoNote(db: Db, adapter: CrmAdapter, input: { rfp_id: string; actor_id: string; deal: boolean; sequence?: number; correlation_id?: string; env?: Record<string, string | undefined> }): Promise<NoteAdded> {
  const p = previewGoNoGoNote(db, input);
  if (!p.ok) return p;
  if (!adapter.configured() || !adapter.addNote) return { ok: false, message: "The CRM connection isn't set up on this server." };
  const { preview } = p;
  const goes: Array<{ module: CrmNoteModule; id: string }> = [{ module: "RFPS_Details", id: preview.targets.record_id }];
  if (input.deal && preview.targets.deal_id) goes.push({ module: "Deals", id: preview.targets.deal_id });
  const notes: Array<{ module: CrmNoteModule; id: string }> = [];
  const refused: string[] = [];
  for (const g of goes) {
    const r = await adapter.addNote(g.module, g.id, { title: preview.title, body: preview.body }).catch((err: Error) => ({ ok: false as const, message: err.message }));
    if (r.ok) notes.push({ module: g.module, id: r.id });
    else refused.push(`${g.module === "Deals" ? "the deal" : "the RFP record"} (${r.message})`);
  }
  if (!notes.length) return { ok: false, message: `The CRM didn't take the note: ${refused.join("; ")}.` };
  recordEvent(db, {
    correlation_id: input.correlation_id ?? `crm-note-${randomUUID()}`,
    rfp_id: input.rfp_id,
    event_type: NOTE_ADDED,
    actor_type: "user",
    actor_id: input.actor_id,
    reason: `Added the go/no-go summary as a note on ${notes.map((n) => (n.module === "Deals" ? "the deal" : "the RFP record")).join(" and ")}`,
    related_object_type: "go_no_go_summary",
    related_object_id: input.rfp_id,
    metadata: { sequence: preview.version.sequence, hash: preview.version.hash, made_at: preview.version.made_at, notes },
  });
  const where = notes.length === 2 ? "the RFP's CRM record and its deal" : notes[0]!.module === "Deals" ? "the deal" : "the RFP's CRM record";
  return { ok: true, message: `Note added to ${where}.${refused.length ? ` The CRM didn't take it on ${refused.join("; ")}.` : ""}`, notes };
}
