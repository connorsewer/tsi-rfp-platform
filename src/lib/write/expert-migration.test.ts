import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { clearFixturePeople } from "@/test/people";

// D-509, migration 0094: an instruction's person becomes its expert, once, and a question's writer stays.
const SQL = fs.readFileSync(path.join(process.cwd(), "drizzle/0094_requirement_experts.sql"), "utf8");
/** The data part only: the columns already exist on a migrated database. */
const copy = SQL.split("--> statement-breakpoint").filter((s) => !s.includes("ALTER TABLE"));

describe("migration 0094", () => {
  it("moves an instruction's person to its expert, maps a sign-in name, leaves questions and strangers, and moves nothing twice", () => {
    const db = openDb(":memory:");
    clearFixturePeople(db); // the migration maps a sign-in name to People; only Neil Carter is on it here (D-447)
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
    const neil = db.insert(S.people).values({ name: "Neil Carter" }).returning().get();
    const row = (ordinal: number, kind: "question" | "instruction", owner: string | null) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, kind, category: "other", requirement_text: `Row ${ordinal}`, normalized_requirement: "x", proposed_domain_owner_id: owner }).returning().get();
    const question = row(0, "question", neil.person_id);
    const instruction = row(1, "instruction", neil.person_id);
    const nobody = row(2, "instruction", null);
    // A self-assign stores the sign-in name; it maps to the person through accounts.
    db.insert(S.accounts).values({ person_id: neil.person_id, actor_id: "neil.carter", role: "writer" }).run();
    const self = row(3, "instruction", "neil.carter");
    const stranger = row(4, "instruction", "someone.gone");
    db.insert(S.workflow_events)
      .values({ correlation_id: "c", rfp_id: rfp.rfp_id, event_type: "requirement.owner_assigned", actor_type: "user", actor_id: "nikki.parker", related_object_type: "requirement", related_object_id: instruction.requirement_id, event_at: "2026-11-01T10:00:00.000Z" })
      .run();

    const apply = () => copy.forEach((s) => db.$client.exec(s));
    apply();
    const get = (id: string) => db.select().from(S.requirements).where(eq(S.requirements.requirement_id, id)).get()!;
    expect(get(instruction.requirement_id)).toMatchObject({ expert_person_id: neil.person_id, expert_set_by: "signet:0094", expert_set_at: "2026-11-01T10:00:00.000Z", proposed_domain_owner_id: null });
    expect(get(question.requirement_id)).toMatchObject({ expert_person_id: null, expert_set_by: null, proposed_domain_owner_id: neil.person_id });
    expect(get(nobody.requirement_id)).toMatchObject({ expert_set_by: null });
    expect(get(self.requirement_id)).toMatchObject({ expert_person_id: neil.person_id, expert_set_by: "signet:0094", proposed_domain_owner_id: null });
    expect(get(stranger.requirement_id)).toMatchObject({ expert_person_id: null, expert_set_by: null, proposed_domain_owner_id: "someone.gone" });

    // A person changes the expert, then the migration runs again: their choice stays.
    db.update(S.requirements).set({ expert_person_id: null, expert_set_by: "joanna.neal" }).where(eq(S.requirements.requirement_id, instruction.requirement_id)).run();
    apply();
    expect(get(instruction.requirement_id)).toMatchObject({ expert_person_id: null, expert_set_by: "joanna.neal" });
  });
});
