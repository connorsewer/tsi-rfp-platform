import Database from "better-sqlite3";
import { expect, test } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * Library › Facts and an RFP's Facts registry only read. The answers' fact links are kept by the
 * writes that change them (fact-links.ts refreshAnswerLinks), so loading either page writes no row.
 */

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/** Every table's row count, and the fact links as written, read on a separate read-only connection. */
function snapshot(): { counts: Record<string, number>; links: unknown } {
  const db = new Database(E2E.db, { readonly: true, fileMustExist: true });
  try {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'content_fts%'`).all() as Array<{ name: string }>;
    const counts = Object.fromEntries(tables.map(({ name }) => [name, (db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n]));
    const links = db.prepare(`SELECT content_item_id, fact_id, mention, content_hash, created_at FROM fact_links ORDER BY content_item_id, fact_id, mention`).all();
    return { counts, links };
  } finally {
    db.close();
  }
}

/** Gives one answer's links the hash of older words, so a page that brings links up to date has a row to write. */
function makeOneStale(): () => void {
  const db = new Database(E2E.db, { fileMustExist: true });
  const { id, hash } = db.prepare("SELECT content_item_id AS id, content_hash AS hash FROM fact_links ORDER BY content_item_id LIMIT 1").get() as { id: string; hash: string };
  const set = db.prepare("UPDATE fact_links SET content_hash = ? WHERE content_item_id = ?");
  set.run("older-words", id);
  return () => {
    set.run(hash, id);
    db.close();
  };
}

test("loading Library › Facts and the Facts registry writes no row, even with a link out of date", async ({ page }) => {
  const putBack = makeOneStale();
  try {
    const before = snapshot();
    await page.goto("/content/facts");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.goto(`/rfps/${SGI}/drafting/registry`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(snapshot()).toEqual(before);
  } finally {
    putBack();
  }
});
