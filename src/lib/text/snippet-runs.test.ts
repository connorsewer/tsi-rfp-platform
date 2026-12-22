import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { snippetText } from "./rich";

/**
 * D-653: search results never show a word style's mark, as SQLite's own snippets cut it: at the
 * start or end of the snippet, at each " … ", and with the found word marked inside the mark.
 */
const BODY =
  "TSI has handled collections for public agencies since 1980 and keeps every record on shore. " +
  "We hold a [[run:dark-blue]]SOC 2 Type II report[[/run]] each year, and a [[run:light-blue]]PCI DSS[[/run]] report one month later. " +
  "Our staff answer calls in English and French, and every call is recorded for quality review by the team lead.";

describe("search snippets of coloured words (D-653)", () => {
  const db = new Database(":memory:");
  db.exec("CREATE VIRTUAL TABLE t USING fts5(body, tokenize='porter unicode61')");
  db.prepare("INSERT INTO t (body) VALUES (?)").run(BODY);
  const shots = (term: string, open: string, close: string) =>
    Array.from({ length: 22 }, (_, i) => i + 3).map((n) =>
      (db.prepare(`SELECT snippet(t, 0, ?, ?, ' … ', ?) AS s FROM t WHERE t MATCH ?`).get(open, close, n, term) as { s: string }).s,
    );

  it.each(["blue", "SOC", "report", "hold", "PCI", "month", "year", "dark"])("shows no mark around %s, at any length", (term) => {
    for (const [open, close] of [["", ""], ["\u0002", "\u0003"]]) {
      for (const raw of shots(term, open, close)) {
        const shown = snippetText(raw);
        expect(shown, raw).not.toMatch(/\[\[|\]\]|run:|\/run|dark-blue|light-blue/);
      }
    }
  });

  it("keeps the words and a found word's marks", () => {
    const raw = (db.prepare(`SELECT snippet(t, 0, char(2), char(3), ' … ', 12) AS s FROM t WHERE t MATCH 'SOC'`).get() as { s: string }).s;
    expect(snippetText(raw)).toContain("\u0002SOC\u0003 2 Type II report");
  });
});
