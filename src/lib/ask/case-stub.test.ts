import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { caseStub, nextId } from "./case-stub";
import { Scenario } from "./eval/scenario";
import { endTurn, openConversation, saveStep, startTurn, type Part } from "./store";
import { flagTurn } from "./turn-flags";

const joanna: Principal = {
  person_id: "p-joanna",
  actor_id: "joanna.neal",
  role: "writer",
  via: "button",
  correlation_id: "ask-flag.joanna.neal",
};
const say = (text: string): Part[] => [{ type: "text", text }];

describe("a flagged turn as a scenario stub", () => {
  it("carries the page, the questions leading up to it and the checks left empty, and parses as a scenario once they are filled", () => {
    const db = openDb(":memory:");
    const rfp_id = db
      .insert(S.rfp_opportunities)
      .values({
        rfp_name: "Harbor",
        issuer_name: "Harbor County",
        lifecycle_state: "drafting",
      })
      .returning()
      .get().rfp_id;
    const c = openConversation(db, joanna, {
      scope: "rfp",
      rfp_id,
      title: "Harbor",
    });
    if (!c.ok) throw new Error(c.message);
    const turn = (q: string, a: string) => {
      const t = startTurn(db, joanna, {
        conversation_id: c.conversation.conversation_id,
        message: say(q),
        tier: "reasoning",
        context: { path: `/rfps/${rfp_id}/plan?task=1`, rfp_id },
      });
      if (!("turn_id" in t)) throw new Error("no turn");
      saveStep(db, t.turn_id, 1, [
        ...say(a),
        {
          type: "tool-page_read",
          toolCallId: "r",
          state: "output-available",
          input: {},
          output: { ok: true },
        } as unknown as Part,
      ]);
      endTurn(db, t.turn_id, "done");
      return t.turn_id;
    };
    turn("What is on Plan?", "Eight tasks.");
    const wrong = turn("Who owns the staffing section?", "Neil does.");

    expect(caseStub(db, wrong)).toMatchObject({ ok: false });
    flagTurn(db, joanna, wrong, "It's Walt.");
    const made = caseStub(db, wrong, { id: "R-99" });
    if (!made.ok) throw new Error(made.message);
    expect(made.stub).toMatchObject({
      id: "R-99",
      where: "/rfps/{DRAFT}/plan?task=1",
      say: ["What is on Plan?", "Who owns the staffing section?"],
      expect: [],
      who: "W1",
    });
    const note = String(made.stub.note);
    expect(note).toContain("They said: It's Walt.");
    expect(note).toContain("Signet said: Neil does.");
    expect(note).toContain("Tools it called: page_read.");
    expect(note).not.toContain(wrong);
    expect(note).not.toContain(rfp_id);
    // Empty checks are a draft, but the file is shaped as a scenario so filling expect is all that is left.
    expect(Scenario.safeParse({ ...made.stub, expect: [{ status: "done" }] }).success).toBe(true);
  });

  it("numbers a stub after the highest scenario or stub, in either folder", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stubs-"));
    expect(nextId([path.join(dir, "none")])).toBe("R-01");
    fs.writeFileSync(path.join(dir, "R-41.json"), "{}");
    fs.writeFileSync(path.join(dir, "S2-60.json"), "{}");
    expect(nextId([dir])).toBe("R-42");
  });
});
