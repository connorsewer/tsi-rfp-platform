import { diffWords } from "diff";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, response_items } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { addedBlockedClaims, addedUnreadableHeading, batch, movedOnRewrite, noRedo, type ProposedChange, type TextChange } from "@/lib/changes/proposed";
import { threadsOnChange } from "@/lib/comments/on-change";
import { documentImport } from "./upload";
import { changeOrder, displayMarkers, numberedMarkers } from "./word-tags";
import { fieldMark, LETTER_MAX, lineLeadIn, printedNow } from "./proposal/build";
import { fieldOfTarget, LETTER_OUTSIDE, WORD_FIELD_LABEL } from "./proposal/word-fields";
import { rowsAsWords } from "@/lib/text/rich";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowNamesFor } from "@/lib/extract/row-name";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";
import type { CertificationSet } from "@/lib/governance/certification-set";

export type DiffPart = { kind: "same" | "add" | "del"; text: string };

export interface ChangeRow {
  change_id: string;
  /** The RFP the change belongs to; null for a library entry's own. */
  rfp_id: string | null;
  source: ProposedChange["source"];
  /** Why it is proposed, when a pass proposed it. */
  reason: string | null;
  /** The proposal as the preview edits it: citations as [S1], numbered as the diff shows them. */
  editable: string;
  target_type: "response_item" | "content_item" | "proposal_field";
  label: string;
  /** The question an answer answers, or an entry's title; a proposal line's name (D-277). */
  question: string;
  /** D-277: the letter's words before a clause line ("TSI will"), shown muted before its redline. */
  lead_in: string | null;
  /** An entry's trust (an unreviewed import's title is its document's words); null for an answer. */
  trust: string | null;
  href: string;
  base_version: number;
  current_version: number;
  authors: string[];
  decision: "pending" | "accepted" | "rejected";
  decided: string | null;
  result_version: number | null;
  parts: DiffPart[];
  /** What the app holds now, when it moved on after the download. */
  current_text: string | null;
  /** Claims TSI may not make that the proposal would add (D-086): accepting refuses until they are edited out. */
  blocked: string[];
  /** D-425: a heading the change adds that would come back as words, as the line that says what to change; accepting refuses while it stands. */
  heading_problem: string | null;
  /** Proposed in an Ask conversation that had read text from outside TSI, so the review says so. */
  marked: boolean;
  /** D-204: open comment threads on the words this change rewrites, which "Accept and resolve" settles in one press. */
  threads: number;
  /** D-250: a pending change to an answer whose newest version is approved, which "Accept and approve" takes in one press. */
  approved: boolean;
  /** D-414: a letter a person typed outside the Letter box in Word: accepted as "Use as the letter body", never by Accept all. */
  outside: boolean;
  /** D-414: a letter longer than the Letter box holds; accepting keeps only its first part, so the review says so. */
  over: number | null;
  /** D-422: an AI rewrite whose answer was saved again since, so it is redone on the latest words, never accepted on top. */
  redo: boolean;
  /** D-422: for a row to redo that its card can't redo, what the person does instead (`noRedo`). */
  no_redo: string | null;
}

/** A batch of proposed changes, ready to read: word-level diffs from the base version to the proposal. */
export function changeRows(db: Db, changes: TextChange[]): ChangeRow[] {
  const reqIds = changes.filter((c) => c.target_type === "response_item").map((c) => c.target_id);
  const itemIds = changes.filter((c) => c.target_type === "content_item").map((c) => c.target_id);
  const names = rowNamesFor(db, reqIds);
  const reqs = new Map((reqIds.length ? db.select().from(requirements).where(inArray(requirements.requirement_id, reqIds)).all() : []).map((r) => [r.requirement_id, r]));
  const items = new Map((itemIds.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, itemIds)).all() : []).map((c) => [c.content_item_id, c]));
  // Each RFP's Facts, read once: what a change may claim is read against them (D-596).
  const sets = new Map<string | null, CertificationSet>();
  const heldFor = (rfp_id: string | null) => sets.get(rfp_id) ?? sets.set(rfp_id, certificationsForRfp(db, rfp_id)).get(rfp_id)!;

  return changes.map((c) => {
    const base = c.base_text;
    const shown = c.edited_text ?? c.proposed_text;
    const held = heldFor(c.rfp_id);
    const order = changeOrder(base, shown);
    const diff = diffWords(numberedMarkers(base, order), numberedMarkers(shown, order));
    const parts: DiffPart[] = diff.map((d) => ({ kind: d.added ? "add" : d.removed ? "del" : "same", text: d.value }));
    let label = "", question = "", href = "", current_text: string | null = null, trust: string | null = null, lead_in: string | null = null;
    let current_version = c.current_version;
    let approved = false;
    if (c.target_type === "response_item") {
      const r = reqs.get(c.target_id);
      label = (r && names.get(r.requirement_id)) ?? "Answer";
      question = rowsAsWords(r?.requirement_text ?? "");
      href = r ? `/rfps/${r.rfp_id}/drafting?requirement=${r.requirement_id}` : "#";
      if (c.decision === "pending") {
        const now = db.select().from(response_items).where(eq(response_items.requirement_id, c.target_id)).all().sort((a, b) => b.version - a.version)[0];
        if (now && now.version > c.base_version) {
          current_text = displayMarkers(now.response_text, base);
          current_version = now.version;
        }
        approved = isApprovedStatus(now?.status) && !!now && now.version <= c.base_version;
      }
    } else if (c.target_type === "proposal_field") {
      // D-277: a line of the branded proposal, read against what Draft › Proposal says now.
      const line = fieldOfTarget(c.target_id);
      label = "Proposal";
      question = line ? WORD_FIELD_LABEL[line.field] : "Proposal line";
      href = line ? `/rfps/${line.rfp_id}/drafting/proposal` : "#";
      if (line) lead_in = lineLeadIn(db, line.rfp_id, line.field);
      if (line && c.decision === "pending") {
        const now = printedNow(db, line.rfp_id, line.field);
        current_version = fieldMark(db, line.rfp_id, line.field);
        if (now.trim() !== base.trim()) current_text = now;
      }
    } else {
      const it = items.get(c.target_id);
      label = "Entry";
      question = it?.title ?? "";
      trust = it?.trust_status ?? null;
      href = `/content/${c.target_id}`;
      if (it) current_version = it.version;
      if (c.decision === "pending" && it && it.version > c.base_version) current_text = it.content_text_or_reference;
    }
    return {
      change_id: c.proposed_change_id,
      rfp_id: c.rfp_id,
      source: c.source,
      reason: c.reason,
      editable: numberedMarkers(c.proposed_text, changeOrder(base, c.proposed_text)),
      target_type: c.target_type,
      label,
      question,
      lead_in,
      trust,
      href,
      base_version: c.base_version,
      current_version,
      redo: c.decision === "pending" && movedOnRewrite(db, c) !== null,
      no_redo: noRedo(c.source),
      authors: c.authors,
      decision: c.decision,
      decided: c.decided_by ? actorName(c.decided_by) : null,
      result_version: c.result_version,
      parts,
      current_text,
      blocked: c.decision === "pending" ? addedBlockedClaims(base, shown, held) : [],
      heading_problem: c.decision === "pending" ? addedUnreadableHeading(base, shown) : null,
      marked: c.provenance?.marked === true,
      threads: c.decision === "pending" && c.target_type === "response_item" ? threadsOnChange(db, c.target_id, base, shown).length : 0,
      approved,
      outside: c.target_type === "proposal_field" && c.reason === LETTER_OUTSIDE,
      over: c.target_type === "proposal_field" && fieldOfTarget(c.target_id)?.field === "letter_body" && c.proposed_text.trim().length > LETTER_MAX ? LETTER_MAX : null,
    };
  });
}

export function changesView(db: Db, document_import_id: string) {
  const found = documentImport(db, document_import_id);
  if (!found) return null;
  return { import: { ...found.import, uploaded_by_name: actorName(found.import.uploaded_by) }, rows: changeRows(db, found.changes) };
}

/** Any batch: the drafting notes' or the consistency pass's. */
export const batchRows = (db: Db, batch_id: string) => changeRows(db, batch(db, batch_id));

export type ChangesView = NonNullable<ReturnType<typeof changesView>>;
