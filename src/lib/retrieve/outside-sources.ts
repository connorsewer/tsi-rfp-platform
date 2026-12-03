import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { sme_questions, writer_words } from "@/lib/domain/schema";
import { EXPERT_REPLY_ORIGIN, EXPERT_REPLY_PREFIX, expertReply, expertReplySources, smeIdOf } from "./expert-replies";
import { WRITER_WORD_ORIGIN, WRITER_WORD_PREFIX, writerWord, writerWordRowId, writerWordSources } from "./writer-words";
import type { SearchHit } from "./search";

/**
 * Sources a draft may cite that are not library entries: an expert's recorded reply (D-114), a writer's
 * word (D-591), and any later kind. Each is frozen into a snapshot by an id with its kind's prefix (no colon, so
 * evidence refs keep their shape), read now through `outsideSource`, and never a library entry.
 * Snapshot loading, the trust check, the evidence panel and the drafter read every kind through
 * this one door.
 */

export interface OutsideSource {
  id: string;
  title: string;
  /** What the drafter and the checks read. */
  body: string;
  hash: string;
  rfp_id: string;
  requirement_id: string | null;
  /** For the evidence panel, in a library entry's shape. */
  content_type: string;
  origin: string;
  origin_ref: string;
  /** Who said it, shown as the panel's owner. */
  by: string | null;
  /** The panel's words: the tag over the title, and the label beside who said it. */
  tag: string;
  by_label: string;
  /** Why it no longer counts for later drafts, in words, or null while it does. */
  taken_back: string | null;
  /** The trust check's line for an answer that cites it. */
  trust_detail: string;
}

/** What a draft's source reference may name (`proposed_changes.provenance.sources`). */
export type CitedObjectType = "content_item" | "sme_question" | "writer_word";

interface Kind {
  prefix: string;
  load: (db: Db, id: string) => OutsideSource | null;
  /** The ones for this question on this RFP that go to the top of a first draft's frozen set. */
  hits: (db: Db, input: { rfp_id: string; requirement_id: string }) => SearchHit[];
  /** What a source reference to one names, from its id alone. */
  object: (id: string) => { type: CitedObjectType; id: string };
  /** The RFP it belongs to, even when it can no longer be read. */
  rfpOf: (db: Db, id: string) => string | null;
  /** What the panel and the trust check say when it can no longer be read. */
  gone: { title: string; panel: string; trust: string };
}

const EXPERT: Kind = {
  prefix: EXPERT_REPLY_PREFIX,
  load: (db, id) => {
    const r = expertReply(db, id);
    return r
      ? {
          id: r.id,
          title: r.title,
          body: r.body,
          hash: r.hash,
          rfp_id: r.rfp_id,
          requirement_id: r.requirement_id,
          content_type: "expert_reply",
          origin: EXPERT_REPLY_ORIGIN,
          origin_ref: r.sme_question_id,
          by: r.expert,
          tag: "Expert reply, not in the library yet",
          by_label: "Expert",
          taken_back: null,
          trust_detail: `Not approved: ${r.title} is not in the library yet. Its owner reviews it once it is added from the Library Inbox.`,
        }
      : null;
  },
  hits: expertReplySources,
  object: (id) => ({ type: "sme_question", id: smeIdOf(id) }),
  rfpOf: (db, id) => db.select({ rfp: sme_questions.rfp_id }).from(sme_questions).where(eq(sme_questions.sme_question_id, smeIdOf(id))).get()?.rfp ?? null,
  gone: { title: "Expert reply", panel: "This expert reply was changed or removed.", trust: "The cited expert reply was changed or removed, so it cannot be read." },
};

const WRITER: Kind = {
  prefix: WRITER_WORD_PREFIX,
  load: (db, id) => {
    const w = writerWord(db, id);
    return w
      ? {
          id: w.id,
          title: w.title,
          body: w.body,
          hash: w.hash,
          rfp_id: w.row.rfp_id,
          requirement_id: w.row.requirement_id,
          content_type: "writer_word",
          origin: WRITER_WORD_ORIGIN,
          origin_ref: w.row.writer_word_id,
          by: w.by,
          tag: "Words from a writer, not in the library",
          by_label: "Writer",
          taken_back: w.taken_back,
          trust_detail: w.taken_back
            ? `Taken back by ${w.taken_back}: ${w.title}. Check the answer still says what TSI does.`
            : `The writer's word, not a library entry: ${w.title}. Check it is true before it goes out.`,
        }
      : null;
  },
  hits: writerWordSources,
  object: (id) => ({ type: "writer_word", id: writerWordRowId(id) }),
  rfpOf: (db, id) => db.select({ rfp: writer_words.rfp_id }).from(writer_words).where(eq(writer_words.writer_word_id, writerWordRowId(id))).get()?.rfp ?? null,
  gone: { title: "Words from a writer", panel: "These words from a writer were removed.", trust: "The cited words from a writer were removed, so they cannot be read." },
};

/** Expert replies first: a reply is an expert's answer, a writer's word only fills what no source says. */
const KINDS: readonly Kind[] = [EXPERT, WRITER];

const kindOf = (id: string) => KINDS.find((k) => id.startsWith(k.prefix));

export const isOutsideSourceId = (id: string) => !!kindOf(id);

/** One outside source by its snapshot id, as it reads now. Null when it is gone, or the id is a library entry's. */
export const outsideSource = (db: Db, id: string): OutsideSource | null => kindOf(id)?.load(db, id) ?? null;

/** Every kind's sources for a question, in kind order, for the top of a first draft's frozen set. */
export const outsideSourceHits = (db: Db, input: { rfp_id: string; requirement_id: string }): SearchHit[] => KINDS.flatMap((k) => k.hits(db, input));

/** What a draft's source reference names for a cited id: the outside source's own record, or the library entry. */
export function sourceObjectFor(id: string): { source_object_type: CitedObjectType; source_object_id: string } {
  const o = kindOf(id)?.object(id);
  return o ? { source_object_type: o.type, source_object_id: o.id } : { source_object_type: "content_item", source_object_id: id };
}

export const outsideSourceRfp = (db: Db, id: string): string | null => kindOf(id)?.rfpOf(db, id) ?? null;

/** The words for one that can no longer be read. */
export const outsideSourceGone = (id: string) => kindOf(id)?.gone ?? null;

/** An id of the same kind that no row carries, so a hidden one reads exactly as a missing one. */
export const outsideNothing = (id: string, nothing: string) => `${kindOf(id)?.prefix ?? ""}${nothing}`;
