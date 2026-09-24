import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, jobs } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { CLEANUP_KIND, cleanupStatus, runCleanup, startCleanup, type CleanupDeps } from "./cleanup-run";

function seed(): Db {
  const db = openDb(":memory:");
  const add = (title: string, body: string, metadata: Record<string, unknown> = {}, trust = "imported_unreviewed") => {
    const hash = contentHash(title, body);
    db.insert(content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: hash, origin: "responsive_export", trust_status: trust as "imported_unreviewed", metadata: typeof metadata.enrichment === "string" ? { enrichment: { content_hash: hash, at: "2026-09-20T00:00:00Z" } } : metadata })
      .run();
  };
  add("Tagged", "Read at these words.", { enrichment: "current" });
  add("Edited", "New words since.", { enrichment: { content_hash: "old", at: "2026-09-19T00:00:00Z" } });
  add("Never", "Not read yet.");
  add("Folded", "A duplicate.", { refine: { duplicate_of: "x" } });
  add("Dated", "Rates as of 2019.", { enrichment: { content_hash: "old", at: "2026-09-19T00:00:00Z", out_of_date: true, out_of_date_probability: 0.9 } });
  add("Retired", "Gone.", {}, "archived");
  return db;
}

const down: CleanupDeps = {
  refine: { judge: async () => Promise.reject(new Error("down")) },
  enrich: { judge: async () => Promise.reject(new Error("down")), summarize: async () => Promise.reject(new Error("down")) },
};

describe("library cleanup from the Library page (audit A-08)", () => {
  it("counts what the tagging pass read at the current words and what changed since", async () => {
    const s = await cleanupStatus(seed());
    expect(s).toMatchObject({ in_use: 4, tagged: 1, changed: 2, untagged: 1, last_tagged_at: "2026-09-20T00:00:00Z", job: null });
    expect(s.next.entries).toBe(3);
  });

  it("runs the passes as one job, one at a time, and ends on a line in words", async () => {
    const db = seed();
    expect(await runCleanup(db, down, "c")).toMatch(/^Tagged 0 entries/);
    expect(startCleanup(db, down)).toMatchObject({ ok: true });
    expect(startCleanup(db, down)).toMatchObject({ ok: false, message: "Library cleanup is already running." });
    for (let i = 0; i < 100 && db.select().from(jobs).all().some((j) => j.status === "running"); i++) await new Promise((r) => setTimeout(r, 10));
    const job = db.select().from(jobs).all().find((j) => j.kind === CLEANUP_KIND)!;
    expect(job.status).toBe("succeeded");
    expect((await cleanupStatus(db)).job?.status).toBe("succeeded");
  });
});
