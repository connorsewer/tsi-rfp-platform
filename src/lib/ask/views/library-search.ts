import { askLibrary, estimatedAskCostUsd } from "@/lib/library/ask";
import { snippetText } from "@/lib/text/rich";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * Library › Draft an answer from the library (D-065), opened on `?q=`: the closest entries to a
 * question in the buyer's words, and what a suggested answer would cost. The page has Jev rank
 * them by meaning, beside a meaning search; a view never calls a model, so this one runs the same
 * search without either, finding and ranking by the question's words (and an expansion of it
 * only when one is stored), and says so. An unreviewed import's title and snippet come back marked.
 */
export const librarySearchView = defineView({
  route: "/content/search",
  title: "Draft an answer from the library",
  read: async ({ db, search }) => {
    const q = (search.get("q") ?? "").trim().slice(0, 1_000);
    if (!q) return { question: null };
    // No gateway: no embeddings, no expansion beyond a stored one, no judge.
    const result = await askLibrary(db, undefined, q, "ask.view.library-search");
    return {
      question: q,
      ranked_by: result.ranked_by,
      meaning_check: "not run here: the page has the fact checker rank these by meaning, so its order can differ",
      matched: result.matched,
      entries: result.hits.map((h) => ({ id: h.content_item_id, title: entryWords(h.trust_status, h.title), trust: h.trust_status, snippet: entryWords(h.trust_status, snippetText(h.snippet)), found_only: h.found_only ?? null })),
      suggested_answer_cost_usd: result.hits.length ? await estimatedAskCostUsd(db, q, result.hits.map((h) => h.content_item_id)) : null,
    };
  },
});
