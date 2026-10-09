import { comparePair, type CompareSide } from "@/lib/library/compare";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * Library › Compare two answers (D-072): both entries' words, the words only each side has, and
 * what the cleanup pass said about the pair. An entry that is an unreviewed import has its title
 * and words marked.
 */
export const libraryCompareView = defineView({
  route: "/content/[id]/compare/[other]",
  title: "Compare two answers",
  read: ({ db, params }) => {
    const c = comparePair(db, params.id, params.other);
    if (!c) return null;
    const side = (s: CompareSide) => ({
      id: s.id,
      title: entryWords(s.trust_status, s.title),
      trust: s.trust_status,
      version: s.version,
      used: s.usage_count,
      updated: s.updated,
      text: entryWords(s.trust_status, s.text),
      // The runs the page marks as missing from the other side; past the word limit it marks none.
      only_here: c.too_long
        ? null
        : entryWords(
            s.trust_status,
            s.segments
              .filter((x) => x.changed)
              .map((x) => x.text.trim())
              .filter(Boolean)
              .join(" … "),
          ),
    });
    return { relation: c.relation, retired: c.retired, too_long_to_mark: c.too_long, a: side(c.a), b: side(c.b) };
  },
});
