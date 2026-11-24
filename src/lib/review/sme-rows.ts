import { instantMs } from "@/lib/time/zone";
import type { SmeReplyNote } from "./sme-check";
import type { WriterFiles } from "./writer-file-words";
import type { ShownStatement } from "./statement-words";

/**
 * The expert-question list's rows and filters, with no database import, so the client list
 * (components/write/sme-questions.tsx) can use them without pulling the server code in.
 */

export const SME_FILTERS = [
  { key: "all", label: "All", empty: "No expert questions on this RFP." },
  { key: "approval", label: "Needs approval", empty: "Nothing is waiting for dispatch approval." },
  { key: "waiting", label: "Waiting", empty: "Nothing is waiting on an expert." },
  { key: "overdue", label: "Late", empty: "Nothing is late." },
  { key: "answered", label: "Answered", empty: "No answers recorded yet." },
] as const;
export type SmeFilter = (typeof SME_FILTERS)[number]["key"];

export interface SmeRow {
  id: string;
  subject: string;
  body: string;
  status: string;
  domain: string;
  due_at: string | null;
  created_at: string;
  requirement_id: string | null;
  requirement_label: string | null;
  response_item_id: string | null;
  response_version: number | null;
  person: { id: string; name: string; department: string | null; title: string | null; away_until: string | null } | null;
  /** Only when nobody is on file: the people Nikki can pick from, directory-listed first. */
  candidates: Array<{ id: string; name: string; department: string | null }> | null;
  /** D-022. Who else covers the subject area (the backup, or the owner when a backup was asked), for an overdue or away answer. */
  alternate: { name: string; role: "backup" | "owner"; phone: string | null; email: string | null } | null;
  /** The domain's routing today: primary owner, their backup, another owner, or nobody on file. */
  routing: "primary" | "backup" | "fallback" | "unassigned";
  dispatch: { by: string; at: string } | null;
  /** D-212. The question is on its expert's link now (`on`), and that expert has a link on this RFP at all (`has`). */
  link: { on: boolean; has: boolean };
  /** Ask drafted it in a conversation that read text from outside TSI, so the approval says so. */
  marked?: true;
  answer: { text: string; at: string | null; by: string | null; note: SmeReplyNote | null } | null;
  /**
   * D-337: a reply sent with files: the expert's own words, and each file once with the lines Signet
   * found in it (none for a gate's supporting files, which are kept and never read, D-337b1).
   */
  /** D-337b2: `by` is who put the files in (the expert on their link, or a writer); `added_by` names the writer. */
  /** D-337b2: on an open question with an expert, the files a writer added that the expert emailed, and Signet's reading of them. */
  writerFiles?: WriterFiles;
  /** D-338: the short statements the expert checks, and whether Signet can make them now (before sending, with a draft). */
  statements?: { items: ShownStatement[]; can_make: boolean; draft: boolean; changeable: boolean };
  fromFile?: {
    typed: string;
    by: "expert" | "writer";
    files: Array<{
      id: string;
      name: string;
      kept: boolean;
      lines: Array<{ where: string; text: string }>;
      added_by: string | null;
      /** D-401: where its copy is in the bid, or the forms not yet provided a person may choose, closest name first. Left out for a file taken out. */
      copy?: { in_bid: { name: string; batch: string; exhibit_id: string } | null; choices: Array<{ id: string; name: string; best: boolean }> };
    }>;
  };
}

/**
 * Late is a state the sweep sets, or an open question past its due time. `live` is `asksLive` for the question's RFP
 * (D-332): once the RFP's deadline has gone by, an open question is not late, and not waiting either.
 */
export function isOverdue(r: Pick<SmeRow, "status" | "due_at" | "answer">, now: Date, live = true): boolean {
  if (!live || r.answer || r.status === "answered" || r.status === "withdrawn") return false;
  return r.status === "overdue" || (r.status === "awaiting_response" && !!r.due_at && instantMs(r.due_at) < now.getTime());
}

export function inFilter(r: SmeRow, f: SmeFilter, now: Date, live = true): boolean {
  switch (f) {
    case "approval":
      return r.status === "pending_dispatch_approval";
    case "waiting":
      return live && (r.status === "approved_for_dispatch" || r.status === "awaiting_response") && !isOverdue(r, now);
    case "overdue":
      return isOverdue(r, now, live);
    case "answered":
      return r.status === "answered";
    default:
      return r.status !== "withdrawn";
  }
}

/** Open questions: the sub-nav count. */
export const isOpen = (r: Pick<SmeRow, "status">) => !["answered", "withdrawn", "draft"].includes(r.status);
