import { eq } from "drizzle-orm";
import { threadsByQuestion } from "@/lib/comments/comments";
import { rfp_opportunities } from "@/lib/domain/schema";
import { estimatedDraftCostUsd } from "@/lib/draft/batch";
import { proposalSettings } from "@/lib/export/proposal/build";
import { TEMPLATES } from "@/lib/export/proposal/templates";
import { stripMarkers, stripMarkersKeepLines } from "@/lib/write/citations";
import { figureNamer } from "@/lib/exhibits/read";
import { figuresAsWords, withoutFigures } from "@/lib/exhibits/figures";
import { documentOf, type DocumentAnswer, type DocumentSection } from "@/lib/write/document";
import { chosenFile, sectionsOfFile } from "@/lib/write/document-file";
import { defineView } from "../view";
import { aboutNote } from "./answers";
import { rfpLines, type Lines } from "./lines";

const sectionOut = (s: DocumentSection, lines: Lines) => ({
  section: s.label ?? s.requirement_id ?? "before the first heading",
  title: lines.line(s.requirement_id, s.title),
  review: s.review,
  questions: s.total,
  drafted: s.drafted,
  mine: s.mine,
});

/**
 * Draft › Document: the proposal in the order the buyer reads it. Without `?section=` it reads as
 * an outline, each section's hand-off and each answer's state; with `?section=3.3` (a heading's
 * number, or its row's id) that section in full: headings, lead-ins, questions, words and margin notes.
 * Headings and questions are the buyer's, and come back marked until a person has reviewed them (`./lines`).
 * D-590: with `?file=` (an id from `files`), only that file's questions, as the page's File menu shows them.
 */
export const documentView = defineView({
  route: "/rfps/[rfp_id]/drafting/document",
  title: "Document",
  read: async ({ db, principal, params, search }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const doc = documentOf(db, rfp_id, [principal.person_id, principal.actor_id]);
    const file = chosenFile(doc.files, search.get("file"));
    const sections = file ? sectionsOfFile(doc.sections, file) : doc.sections;
    const lines = rfpLines(db, rfp_id);
    // D-233: a graphic reads as "[Graphic: name]".
    const graphic = figureNamer(db, rfp_id);
    const answers = (s: DocumentSection) => s.blocks.filter((b): b is DocumentAnswer => b.kind === "answer");
    const perDraft = await estimatedDraftCostUsd(db, rfp_id);
    const head = {
      template: TEMPLATES[proposalSettings(db, rfp_id).settings.template].label,
      draft_cost_each_usd: perDraft || null,
      // Only where there is a choice, so a one-file RFP reads as before.
      ...(doc.files.length > 1 ? { files: doc.files, file } : {}),
    };
    const want = search.get("section");
    // Open comment threads by question; Answers, opened on one, reads them in full with their ids (D-211).
    const threads = threadsByQuestion(db, rfp_id, [principal.person_id, principal.actor_id]);
    const open = (id: string) => (threads.get(id) ?? []).filter((t) => !t.resolved);
    const commentsOn = (id: string) => ({ open_comments: open(id).length, for_you: open(id).filter((t) => t.for_me).length });
    if (!want) {
      return {
        ...head,
        sections: sections.map((s) => ({
          ...sectionOut(s, lines),
          answers: answers(s).map((a) => ({ requirement_id: a.requirement_id, label: a.label, status: a.status, owner: a.owner_name, characters: a.item ? withoutFigures(stripMarkers(a.item.text)).length : 0, margin_notes: a.item?.notes.length ?? 0, about: a.about.length, ...commentsOn(a.requirement_id) })),
        })),
      };
    }
    const s = sections.find((x) => x.label === want || x.requirement_id === want);
    if (!s) return { ...head, section_not_found: want, sections: sections.map((x) => sectionOut(x, lines)) };
    return {
      ...head,
      ...sectionOut(s, lines),
      blocks: s.blocks.map((b) =>
        b.kind === "heading"
          ? { heading: lines.line(b.requirement_id, b.text), level: b.level }
          : b.kind === "lead_in"
            ? { lead_in: lines.line(b.requirement_id, b.text) }
            : {
              requirement_id: b.requirement_id,
              label: b.label,
              question: lines.line(b.requirement_id, b.question),
              owner: b.owner_name,
              status: b.status,
              declined: b.declined,
              answer: b.item ? { version: b.item.version, text: stripMarkersKeepLines(figuresAsWords(b.item.text, graphic)), margin: b.item.notes } : null,
              about: b.about.map(aboutNote),
              ...commentsOn(b.requirement_id),
            },
      ),
    };
  },
});
