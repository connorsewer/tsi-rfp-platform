import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { fileBytes, ownFile } from "@/lib/attached/files";
import type { Db } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { content_items, exhibit_ties, exhibit_versions, requirements } from "@/lib/domain/schema";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { DOCUMENT_ORIGIN } from "@/lib/retrieve/import/documents";
import { answersUsing, answersWords, moveFigureIn, putFigure, takeFigureOut } from "./figure-work";
import { canMove, figureIds, wordParagraphs } from "./figures";
import { exhibitRow, kindOf } from "./read";
import { decideWordPicture } from "./word-pictures";
import { exhibitFileProblem } from "./store";
import { addExhibit, addFromLibrary, addVersion, exhibitName, fromLibraryOnRfp, putBackExhibit, requirementOf, takeOffExhibit, tieExhibit, untieExhibit, restoreVersion } from "./work";

/**
 * D-222. The RFP's exhibits, defined once: the Exhibits view's and Draft's buttons serve these through
 * `serverAction` (`app/rfps/[rfp_id]/exhibits/actions.ts`), and Ask runs the same definitions. A file
 * chosen on the page arrives through the page's own upload (`ASK_EXCLUDED`); Ask adds a file the person
 * attached only on a card they press, never on its own. Every other act is reversed by Undo this turn.
 */
type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);
const rfp_id = z.string().min(1).describe("The RFP's id.");
const exhibit_id = z.string().min(1).describe("The exhibit's id, from the RFP's Exhibits view (/rfps/[rfp_id]/exhibits).");
const requirement_id = z.string().min(1).describe("The requirement's id, from the RFP's Requirements or Answers page.");
const ask_file_id = z.string().min(1).max(100).describe("A file the person attached, by its file_id from their message.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
const pages = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}/exhibits`, `/rfps/${i.rfp_id}/drafting`];

/** An exhibit still on the RFP, with its name and the version it is at, for a card; or why there is none. */
function onIt(db: Db, rfp: string, id: string) {
  const e = exhibitRow(db, rfp, id);
  if (!e || e.taken_off_at) return null;
  return { e, name: exhibitName(db, e), versions: { [`rfp_exhibits:${e.exhibit_id}`]: digest(e.version_id, e.taken_off_at) } };
}
const GONE = () => nope("That exhibit is not on this RFP. Read the RFP's Exhibits view for the ones that are.");
const NO_REQ = () => nope("That requirement is not on this RFP. Read its Requirements page for the ids.");

const tiesOf = (db: Db, id: string) =>
  digest(
    db
      .select({ r: exhibit_ties.requirement_id })
      .from(exhibit_ties)
      .where(and(eq(exhibit_ties.exhibit_id, id), isNull(exhibit_ties.untied_at)))
      .all()
      .map((t) => t.r)
      .sort(),
  );

function tiePreview(db: Db, i: { rfp_id: string; exhibit_id: string; requirement_id: string }, untie: boolean): Preview {
  const x = onIt(db, i.rfp_id, i.exhibit_id);
  if (!x) return GONE();
  const req = requirementOf(db, i.rfp_id, i.requirement_id);
  if (!req) return NO_REQ();
  const tied = !!db
    .select({ id: exhibit_ties.tie_id })
    .from(exhibit_ties)
    .where(and(eq(exhibit_ties.exhibit_id, i.exhibit_id), eq(exhibit_ties.requirement_id, i.requirement_id), isNull(exhibit_ties.untied_at)))
    .get();
  if (untie && !tied) return nope(`Nothing changed: ${quoted(x.name)} is not tied to ${req.label}.`);
  if (!untie && tied) return nope(`Nothing changed: ${quoted(x.name)} is already tied to ${req.label}.`);
  return {
    says: untie ? `Untie ${quoted(x.name)} from ${req.label}` : `Tie ${quoted(x.name)} to ${req.label}`,
    shows: { exhibit: x.name, requirement: req.label },
    versions: { ...x.versions, [`exhibit_ties:${i.exhibit_id}`]: tiesOf(db, i.exhibit_id) },
  };
}

function libraryPreview(db: Db, i: { rfp_id: string; content_item_ids: string[]; requirement_id?: string | null }): Preview {
  const ids = [...new Set(i.content_item_ids)];
  const items = db.select({ id: content_items.content_item_id, title: content_items.title, origin: content_items.origin, version: content_items.version }).from(content_items).where(inArray(content_items.content_item_id, ids)).all();
  if (items.length !== ids.length || items.some((x) => x.origin !== DOCUMENT_ORIGIN)) return nope("One of those is not a library document. Read the library for documents' ids.");
  const fresh = items.filter((x) => !fromLibraryOnRfp(db, i.rfp_id, x.id));
  if (!fresh.length) return nope(`Nothing changed: ${items.length === 1 ? "that document is" : "those documents are"} already on this RFP.`);
  const req = i.requirement_id ? requirementOf(db, i.rfp_id, i.requirement_id) : undefined;
  if (i.requirement_id && !req) return NO_REQ();
  const names = fresh.map((x) => quoted(x.title));
  return {
    says: `Add ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]} from the library as ${fresh.length === 1 ? "an exhibit" : "exhibits"}${req ? `, tied to ${req.label}` : ""}`,
    shows: { documents: fresh.map((x) => x.title), requirement: req?.label ?? null },
    versions: Object.fromEntries(fresh.map((x) => [`content_items:${x.id}`, x.version])),
  };
}

function askFilePreview(db: Db, actor_id: string, i: { rfp_id: string; file_id: string; requirement_id?: string | null; exhibit_id?: string }): Preview {
  const file = ownFile(db, actor_id, i.file_id);
  if (!file) return refusal("ask_file_missing");
  const problem = exhibitFileProblem(file.name, file.size_bytes);
  if (problem) return nope(problem);
  const named = `${quoted(file.name)} (${formatBytes(file.size_bytes)})`;
  if (i.exhibit_id) {
    const x = onIt(db, i.rfp_id, i.exhibit_id);
    if (!x) return GONE();
    return {
      says: `Make ${named} the new version of ${quoted(x.name)}, in use everywhere it is tied; the version in use now stays in its history`,
      shows: { file: file.name, exhibit: x.name },
      versions: { ...x.versions, [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
      from: "ask_file",
    };
  }
  const req = i.requirement_id ? requirementOf(db, i.rfp_id, i.requirement_id) : undefined;
  if (i.requirement_id && !req) return NO_REQ();
  return {
    says: `Add ${named} to the RFP as an exhibit${req ? `, tied to ${req.label}` : ""}`,
    shows: { file: file.name, requirement: req?.label ?? null },
    versions: { [`ask_files:${file.file_id}`]: file.sha256.slice(0, 16) },
    from: "ask_file",
  };
}

/** D-233: the answer a graphic goes in, out of or moves in, by its newest version; or why not. */
function figurePreview(db: Db, i: { rfp_id: string; requirement_id: string; exhibit_id: string }, act: "insert" | "remove" | "move", where?: number | null | "up" | "down"): Preview {
  const req = requirementOf(db, i.rfp_id, i.requirement_id);
  if (!req) return NO_REQ();
  const e = exhibitRow(db, i.rfp_id, i.exhibit_id);
  if (!e || (act === "insert" && e.taken_off_at)) return GONE();
  const name = exhibitName(db, e);
  const a = currentResponse(db, req.requirement_id);
  if (!a) return nope(`${req.label} has no answer yet. Draft or write it first.`);
  const versions = { ...(e.taken_off_at ? {} : { [`rfp_exhibits:${e.exhibit_id}`]: digest(e.version_id, e.taken_off_at) }), [`response_items:${req.requirement_id}`]: a.version };
  const inIt = figureIds(a.response_text).includes(i.exhibit_id);
  const where_ = `${req.label}'s answer`;
  if (act === "insert") {
    const mime = db.select({ mime: exhibit_versions.mime }).from(exhibit_versions).where(eq(exhibit_versions.version_id, e.version_id)).get()?.mime ?? "";
    if (kindOf(mime) !== "image") return nope(`${quoted(name)} is not a picture. Only a PNG or JPEG goes inside an answer; tie it as an exhibit instead (exhibit_tie).`);
    const type = db.select({ t: requirements.response_type }).from(requirements).where(eq(requirements.requirement_id, req.requirement_id)).get()?.t;
    if (type === "file_upload") return nope(`${req.label} takes a file, not words. Tie ${quoted(name)} to it instead (exhibit_tie).`);
    if (inIt) return nope(`Nothing changed: ${quoted(name)} is already in ${where_}. Move it instead (answer_figure_move).`);
    const words = wordParagraphs(a.response_text).length;
    const after = typeof where === "number" ? Math.max(0, Math.min(where, words)) : words;
    const spot = after === 0 ? "before its first paragraph" : after >= words ? "at its end" : `after paragraph ${after} of ${words}`;
    return { says: `Put ${quoted(name)} in ${where_}, ${spot}, as version ${a.version + 1}`, shows: { graphic: name, answer: req.label, after }, versions };
  }
  if (!inIt) return nope(`Nothing changed: ${quoted(name)} is not in ${where_}.`);
  if (act === "remove") return { says: `Take ${quoted(name)} out of ${where_}, as version ${a.version + 1}; it stays on the RFP`, shows: { graphic: name, answer: req.label }, versions };
  const way = where === "down" ? "down" : "up";
  if (!canMove(a.response_text, i.exhibit_id, way)) return nope(`Nothing changed: ${quoted(name)} is already at the ${way === "up" ? "top" : "end"} of ${where_}.`);
  return { says: `Move ${quoted(name)} ${way} one paragraph in ${where_}, as version ${a.version + 1}`, shows: { graphic: name, answer: req.label, way }, versions };
}

export const EXHIBIT_ACTIONS = {
  exhibit_add_from_library: defineAction({
    name: "exhibit_add_from_library",
    title: "Add exhibits from the library",
    describe: "Copies library documents onto an RFP as exhibits, optionally tied to one requirement, leaving the library's file where it is.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      content_item_ids: z.array(z.string().min(1)).min(1).max(20).describe("The library documents, by their ids from the library."),
      requirement_id: requirement_id.nullish().describe("A requirement to tie them to, by its id, or null to leave them untied."),
    }),
    preview: (i, { db }) => libraryPreview(db, i),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => addFromLibrary(db, { ...i, actor_id: principal.actor_id }),
  }),

  exhibit_add_from_ask_file: defineAction({
    name: "exhibit_add_from_ask_file",
    title: "Add an exhibit",
    describe: "Adds a file the person attached here to an RFP as an exhibit, optionally tied to one requirement, as Upload files does.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "exhibit_take_off" },
    input: z.object({ rfp_id, file_id: ask_file_id, requirement_id: requirement_id.nullish().describe("A requirement to tie it to, by its id, or null to leave it untied.") }),
    preview: (i, { db, principal }) => askFilePreview(db, principal.actor_id, i),
    lasting: "The file stays with the RFP; taking it off the RFP hides it and keeps it.",
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => {
      const p = askFilePreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const bytes = fileBytes(file);
      if (!bytes) return refusal("ask_file_missing");
      return addExhibit(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, name: file.name, bytes, how: "ask_file", requirement_id: i.requirement_id });
    },
  }),

  exhibit_new_version_from_ask_file: defineAction({
    name: "exhibit_new_version_from_ask_file",
    title: "Upload a new version",
    describe: "Makes an attached file the new version of an exhibit, in use everywhere it is tied, keeping the earlier version in its history.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, exhibit_id, file_id: ask_file_id }),
    preview: (i, { db, principal }) => askFilePreview(db, principal.actor_id, i),
    lasting: "The file stays in the exhibit's history; an earlier version can be put back in use.",
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => {
      const p = askFilePreview(db, principal.actor_id, i);
      if ("ok" in p) return p;
      const file = ownFile(db, principal.actor_id, i.file_id)!;
      const bytes = fileBytes(file);
      if (!bytes) return refusal("ask_file_missing");
      return addVersion(db, { rfp_id: i.rfp_id, exhibit_id: i.exhibit_id, actor_id: principal.actor_id, name: file.name, bytes, how: "ask_file" });
    },
  }),

  exhibit_tie: defineAction({
    name: "exhibit_tie",
    title: "Tie an exhibit",
    describe: "Ties an RFP's exhibit to a requirement it answers, which counts a File upload requirement as answered.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, exhibit_id, requirement_id }),
    preview: (i, { db }) => tiePreview(db, i, false),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => tieExhibit(db, { ...i, actor_id: principal.actor_id }),
  }),

  exhibit_untie: defineAction({
    name: "exhibit_untie",
    title: "Untie an exhibit",
    describe: "Unties an RFP's exhibit from a requirement, leaving the exhibit on the RFP.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, exhibit_id, requirement_id }),
    preview: (i, { db }) => tiePreview(db, i, true),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => untieExhibit(db, { ...i, actor_id: principal.actor_id }),
  }),

  exhibit_take_off: defineAction({
    name: "exhibit_take_off",
    title: "Take an exhibit off the RFP",
    describe: "Takes an exhibit off an RFP: it leaves every list and the response, and its file and ties are kept.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, exhibit_id }),
    preview: (i, { db }) => {
      const x = onIt(db, i.rfp_id, i.exhibit_id);
      if (!x) return GONE();
      // D-233: a graphic inside answers comes out of each, as a new version of each.
      const answers = answersUsing(db, i.rfp_id, i.exhibit_id).map((a) => a.label);
      return {
        says: `Take ${quoted(x.name)} off this RFP; its file is kept${answers.length ? `, and it comes out of ${answersWords(answers)}` : ""}`,
        shows: { exhibit: x.name, in_answers: answers },
        versions: x.versions,
      };
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => takeOffExhibit(db, { ...i, actor_id: principal.actor_id }),
  }),

  exhibit_put_back: defineAction({
    name: "exhibit_put_back",
    title: "Put an exhibit back on the RFP",
    describe: "Puts an exhibit taken off an RFP back on it, with the ties it had.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, exhibit_id: z.string().min(1).describe("The exhibit's id, from the event that took it off on the RFP's Activity.") }),
    preview: (i, { db }) => {
      const e = exhibitRow(db, i.rfp_id, i.exhibit_id);
      if (!e) return GONE();
      if (!e.taken_off_at) return nope(`Nothing changed: ${quoted(exhibitName(db, e))} is on this RFP.`);
      return { says: `Put ${quoted(exhibitName(db, e))} back on this RFP`, versions: { [`rfp_exhibits:${e.exhibit_id}`]: digest(e.version_id, e.taken_off_at) } };
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => putBackExhibit(db, { ...i, actor_id: principal.actor_id }),
  }),

  exhibit_use_version: defineAction({
    name: "exhibit_use_version",
    title: "Use an earlier version",
    describe: "Puts an earlier version of an exhibit back in use everywhere it is tied, keeping the current one in its history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, exhibit_id, version_id: z.string().min(1).describe("The version's id, from the exhibit's versions on the Exhibits view.") }),
    preview: (i, { db }) => {
      const x = onIt(db, i.rfp_id, i.exhibit_id);
      if (!x) return GONE();
      const v = db.select().from(exhibit_versions).where(eq(exhibit_versions.version_id, i.version_id)).get();
      if (!v || v.exhibit_id !== i.exhibit_id) return nope("That version is not this exhibit's.");
      if (x.e.version_id === v.version_id) return nope(`Nothing changed: version ${v.n} is in use.`);
      return { says: `Use version ${v.n} of ${quoted(x.name)} again, everywhere it is tied`, shows: { exhibit: x.name, version: v.n }, versions: x.versions };
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => restoreVersion(db, { ...i, actor_id: principal.actor_id }),
  }),

  answer_figure_insert: defineAction({
    name: "answer_figure_insert",
    title: "Put a graphic in the answer",
    describe: "Puts one of the RFP's pictures inside an answer after a paragraph, as the answer's next version, leaving its words as they are.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id,
      exhibit_id: exhibit_id.describe("The picture's exhibit id (a PNG or JPEG), from the RFP's Exhibits view."),
      after: z.number().int().min(0).nullish().describe("How many paragraphs of the answer's words come before it: 0 puts it first, 1 after the first paragraph; null for the end of the answer."),
    }),
    preview: (i, { db }) => figurePreview(db, i, "insert", i.after ?? null),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => putFigure(db, { ...i, after: i.after ?? null, actor_id: principal.actor_id }),
  }),

  answer_figure_remove: defineAction({
    name: "answer_figure_remove",
    title: "Take a graphic out of the answer",
    describe: "Takes a picture out of an answer as the answer's next version; the picture stays on the RFP.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, exhibit_id: exhibit_id.describe("The picture's exhibit id, as the answer shows it.") }),
    preview: (i, { db }) => figurePreview(db, i, "remove"),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => takeFigureOut(db, { ...i, actor_id: principal.actor_id }),
  }),

  answer_figure_move: defineAction({
    name: "answer_figure_move",
    title: "Move a graphic in the answer",
    describe: "Moves a picture inside an answer one paragraph up or down, as the answer's next version.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, exhibit_id: exhibit_id.describe("The picture's exhibit id, as the answer shows it."), way: z.enum(["up", "down"]).describe("Up or down one paragraph.") }),
    preview: (i, { db }) => figurePreview(db, i, "move", i.way),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }) => moveFigureIn(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * D-233. A person's decision on a picture an uploaded Word copy brought back: a new version, a new
   * graphic, or one taken out. The page's line, never Ask's: Ask can only point to the page.
   */
  word_picture_decide: defineAction({
    name: "word_picture_decide",
    title: "Decide a picture from Word",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, picture_id: z.string().min(1), decision: z.enum(["accepted", "rejected"]) }),
    rfp: onRfp,
    refresh: (i) => [...pages(i), `/rfps/${i.rfp_id}/export`],
    run: (i, { db, principal }) => decideWordPicture(db, { ...i, actor_id: principal.actor_id }),
  }),
};
