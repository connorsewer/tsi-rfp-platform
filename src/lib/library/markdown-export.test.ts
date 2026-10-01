import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { entryMarkdown, libraryMarkdownZip, slug, yamlValue } from "./markdown-export";

const add = (db: ReturnType<typeof openDb>, id: string, title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
  db
    .insert(content_items)
    .values({ content_item_id: id, title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", domain_tags: ["information_security"], ...extra })
    .run();

describe("Library as Markdown (D-153)", () => {
  it("quotes YAML values that would read as something else", () => {
    expect(yamlValue("yes: no")).toBe('"yes: no"');
    expect(yamlValue(null)).toBe("null");
    expect(yamlValue(["a", "b"])).toBe('["a", "b"]');
    expect(slug("What is your SOC 2 report?")).toBe("what-is-your-soc-2-report");
  });

  it("writes front matter, the alternate questions and the plain answer", () => {
    const md = entryMarkdown(
      {
        id: "e1", title: "How are backups encrypted?", body: "AES-256 at rest.", trust: "approved_trusted", lob: '["healthcare"]', topics: '["information_security"]',
        origin: "responsive_export", origin_ref: "row 4", version: 2, usage_count: 7, last_used_at: "2026-05-01", last_reviewed_at: "2026-06-01", next_review_due_at: null,
        owner: "p1", content_hash: "h", created_at: "2026-02-01", metadata: JSON.stringify({ alternate_questions: "Describe backup encryption.\nHow are backups encrypted?" }),
      },
      "Neil Reforsado",
      "2026-10-01T00:00:00.000Z",
    );
    expect(md.startsWith("---\nid: \"e1\"")).toBe(true);
    expect(md).toContain('owner: "Neil Reforsado"');
    expect(md).toContain('lines_of_business: ["healthcare"]');
    expect(md).toContain("- Describe backup encryption.");
    expect(md).not.toContain("- How are backups encrypted?");
    expect(md.trim().endsWith("AES-256 at rest.")).toBe(true);
  });

  it("zips usable entries by topic and leaves out archived and restricted ones", async () => {
    const db = openDb(":memory:");
    add(db, "aaaaaaaa-1", "Backups", "Encrypted with AES-256 every night.");
    add(db, "bbbbbbbb-2", "Old answer", "Retired text.", { trust_status: "archived" });
    add(db, "cccccccc-3", "Reference", "Jane Doe, 555-0100.", { metadata: { restricted: { reasons: ["client_contacts"], by: "x", at: "2026-09-25" } } });
    const out = await libraryMarkdownZip(db, { now: new Date("2026-10-01T00:00:00Z") });
    expect(out.entries).toBe(1);
    expect(out.restricted_left_out).toBe(1);
    const zip = await JSZip.loadAsync(out.buffer);
    expect(Object.keys(zip.files).sort()).toEqual(["README.md", "information-security/", "information-security/backups-aaaaaaaa.md"]);
    const all = await libraryMarkdownZip(db, { includeRestricted: true });
    expect(all.entries).toBe(2);
  });
});
