import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

// D-631. A reply's place in its thread and an exhibit's version number each name one row. The writers
// count max + 1; the database now refuses a second row with the same number, so a slip can never
// show two replies in one place or two files as one version.
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Retention", issuer_name: "Lakeview County", line_of_business: "ARM", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const requirement_id = db.insert(S.requirements).values({ rfp_id, requirement_text: "Describe data retention.", normalized_requirement: "x", category: "security", source_label: "3.3.1" }).returning().get().requirement_id;
  return { db, rfp_id, requirement_id };
}

describe("one row per number (D-631)", () => {
  it("refuses a second comment at the same place in one thread", () => {
    const { db, rfp_id, requirement_id } = setup();
    const comment = (comment_id: string, ordinal: number) => db.insert(S.answer_comments).values({ comment_id, rfp_id, requirement_id, thread_id: "t1", ordinal, body: "Is this still right?", author_name: "Ana Ruiz" }).run();
    comment("t1", 0);
    comment("c1", 1);
    expect(() => comment("c2", 1)).toThrow(/UNIQUE/);
    comment("c3", 2);
  });

  it("refuses a second file with the same version number on one exhibit", () => {
    const { db, rfp_id } = setup();
    db.insert(S.rfp_exhibits).values({ exhibit_id: "e1", rfp_id, version_id: "v1", added_by: "admin-1" }).run();
    const version = (version_id: string, n: number) =>
      db.insert(S.exhibit_versions).values({ version_id, exhibit_id: "e1", n, name: "chart.png", ext: ".png", mime: "image/png", size_bytes: 1, sha256: version_id, stored_path: `/x/${version_id}.png`, how: "upload", added_by: "admin-1" }).run();
    version("v1", 1);
    expect(() => version("v2", 1)).toThrow(/UNIQUE/);
    version("v3", 2);
  });
});
