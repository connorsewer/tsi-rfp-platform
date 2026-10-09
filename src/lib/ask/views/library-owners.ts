import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * Library › Suggested owners (D-042): entries with no owner, grouped by the expert the subject-area
 * map names for their topic and line of business, and the topics nobody on the map covers. Names,
 * subject areas and entry titles only; an unreviewed import's title is its document's, and comes
 * back marked.
 */
export const libraryOwnersView = defineView({
  route: "/content/owners",
  title: "Suggested owners",
  read: ({ db }) => {
    const s = ownerSuggestions(db);
    return {
      matched: s.suggested,
      experts: s.groups.map((g) => ({ person_id: g.person_id, name: g.name, department: g.department, backups: g.backups, subjects: g.subjects, entries: g.count, examples: g.examples.map((e) => entryWords(e.trust_status, e.title)) })),
      without_a_topic: s.no_topic,
      topics_nobody_covers: Object.entries(s.uncovered)
        .sort((a, b) => b[1] - a[1])
        .map(([topic, entries]) => ({ topic, entries })),
    };
  },
});
