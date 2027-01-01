import { createHash } from "node:crypto";
import { applyChange, bare, editChanges, squash, type EditChange } from "./edit-diff";
import { issuerNamedIn } from "@/lib/rfp/client-name";
import { DAY_MS } from "@/lib/time/day";

/** A change counts once it was made in at least this many answers, across at least this many RFPs. */
const EDIT_GROUP_MIN = { answers: 2, rfps: 2 } as const;
/** Days a proposal stays open after the edit was last made. */
const EDIT_PROPOSAL_OPEN_DAYS = 60;

export const CANDIDATE_PREFIX = "edit_group:";

/** One answer a person edited after it was drafted: the drafted words and the words they left. */
export interface EditedAnswer {
  requirement_id: string;
  rfp_id: string;
  rfp_name: string;
  issuer: string;
  label: string;
  drafted: string;
  edited: string;
  editor: string;
  edited_at: string;
  sources: string[];
}

export interface EntryText {
  content_item_id: string;
  body: string;
}

export interface EditGroup {
  /** `edit_group:<hash>`: the Inbox's candidate id, so a decision is recorded like any other. */
  id: string;
  content_item_id: string;
  from: string;
  to: string;
  answers: number;
  rfps: number;
  /** Actor ids of the people who left the edit. */
  people: string[];
  /** Where it was made, newest first, at most six. */
  examples: Array<{ rfp_id: string; rfp_name: string; requirement_id: string; label: string }>;
  last_edit_at: string;
  expires_at: string;
}

const groupId = (entry: string, c: EditChange) => `${CANDIDATE_PREFIX}${createHash("sha1").update(`${entry}\u0000${bare(c.from)}\u0000${squash(c.to).toLowerCase()}`).digest("hex").slice(0, 20)}`;

const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY_MS).toISOString();

/**
 * Each change people made to words a draft took from a library entry, grouped by entry and
 * change; only the ones made in `EDIT_GROUP_MIN` answers across as many RFPs are kept. A change
 * that names the RFP's client is left out: it was written for that client.
 */
export function groupEdits(answers: EditedAnswer[], entries: EntryText[]): EditGroup[] {
  const bodies = new Map(entries.map((e) => [e.content_item_id, e.body] as const));
  const groups = new Map<string, EditGroup & { requirementIds: Set<string>; rfpIds: Set<string>; who: Set<string> }>();
  const newestFirst = [...answers].sort((a, b) => b.edited_at.localeCompare(a.edited_at));
  for (const a of newestFirst) {
    const seen = new Set<string>();
    for (const change of editChanges(a.drafted, a.edited)) {
      if (issuerNamedIn(a.issuer, change.to) && !issuerNamedIn(a.issuer, change.from)) continue;
      for (const entry of new Set(a.sources)) {
        const body = bodies.get(entry);
        if (!body || applyChange(body, change) === body) continue;
        const id = groupId(entry, change);
        // One answer counts once per group, however many times it made the change.
        if (seen.has(id)) continue;
        seen.add(id);
        let g = groups.get(id);
        if (!g) {
          g = { id, content_item_id: entry, ...change, answers: 0, rfps: 0, people: [], examples: [], last_edit_at: a.edited_at, expires_at: "", requirementIds: new Set(), rfpIds: new Set(), who: new Set() };
          groups.set(id, g);
        }
        g.requirementIds.add(a.requirement_id);
        g.rfpIds.add(a.rfp_id);
        g.who.add(a.editor);
        if (g.examples.length < 6) g.examples.push({ rfp_id: a.rfp_id, rfp_name: a.rfp_name, requirement_id: a.requirement_id, label: a.label });
      }
    }
  }
  return [...groups.values()]
    .map(({ requirementIds, rfpIds, who, ...g }) => ({ ...g, answers: requirementIds.size, rfps: rfpIds.size, people: [...who], expires_at: addDays(g.last_edit_at, EDIT_PROPOSAL_OPEN_DAYS) }))
    .filter((g) => g.answers >= EDIT_GROUP_MIN.answers && g.rfps >= EDIT_GROUP_MIN.rfps)
    .sort((a, b) => b.answers - a.answers || b.rfps - a.rfps || b.last_edit_at.localeCompare(a.last_edit_at));
}
