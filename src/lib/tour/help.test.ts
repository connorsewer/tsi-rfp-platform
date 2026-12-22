import { describe, expect, it } from "vitest";
import { teamPageInstead } from "@/lib/shell/team-features";
import { asksHow, HELP_TOPICS, helpGroups, helpTopics, matchHelp } from "./help";
import { answerHow } from "./help-answer";

describe("how do I", () => {
  it("finds the topic from the words people use, as they type", () => {
    expect(matchHelp("how do I ask an expert")[0]?.id).toBe("expert");
    expect(matchHelp("vacation")[0]?.id).toBe("away");
    expect(matchHelp("approve")[0]?.id).toBe("approve");
    expect(matchHelp("sgi 4.01")).toEqual([]);
  });

  it("tells a question from a name to find", () => {
    expect(asksHow("how do I export to word")).toBe(true);
    expect(asksHow("where are the gates?")).toBe(true);
    expect(asksHow("saskatchewan")).toBe(false);
  });

  it("keeps every answer short and every topic distinct", () => {
    expect(new Set(HELP_TOPICS.map((t) => t.id)).size).toBe(HELP_TOPICS.length);
    for (const t of HELP_TOPICS) expect(t.a.length, t.id).toBeLessThanOrEqual(240);
  });

  it("D-636: with the team features hidden, no topic teaches a hidden page and no way starts on one", () => {
    const off = helpTopics(false);
    const hidden = (start: string) => teamPageInstead(start.replace("[rfp_id]", "r1"), false) !== null;
    expect(off.flatMap((t) => t.ways.filter((w) => hidden(w.start)).map(() => t.id))).toEqual([]);
    expect(off.map((t) => t.id)).not.toContain("expert");
    expect(off.map((t) => t.id)).toContain("close-rfp");
    // Design MUST: expert work leaves with the team; the outcome stays, on the Checklist, which shows.
    for (const id of ["send-form", "gate-pass", "departments"]) expect(off.map((t) => t.id)).not.toContain(id);
    expect(off.find((t) => t.id === "outcome")!.ways.map((w) => w.start)).toEqual(["/rfps/[rfp_id]/submission"]);
    expect(helpGroups(off, false).map((g) => g.name)).toEqual(["Every day", "An RFP", "Triage", "Draft", "Submit", "CRM", "Library", "People", "Settings"]);
    expect(matchHelp("how do I ask an expert", 3, true, off).map((t) => t.id)).not.toContain("expert");
    expect(helpTopics(true)).toBe(HELP_TOPICS);
  });

  it("D-650: with the team features hidden, Help asks for no deal owner or lead, and Plan's topics end Draft", () => {
    const off = helpTopics(false);
    expect(off.map((t) => t.id)).not.toContain("assign");
    const draft = helpGroups(off, false).find((g) => g.name === "Draft")!.topics.map((t) => t.id);
    expect(draft[0]).toBe("draft");
    expect(draft.slice(-2)).toEqual(["question-owners", "plan"]);
    expect(helpGroups(HELP_TOPICS, true).map((g) => g.name)).toContain("Who works on it");
  });

  it("drops a topic the model made up, and says so when the help can't answer", async () => {
    const fake = (result: unknown, status = "ok") => ({ generate: async () => ({ ai_run_id: "r", output: { status, result, failure: null } }) }) as never;
    expect(await answerHow(fake({ topic_id: "expert", answer: "Choose Ask an expert." }), "how do I get an sme", "c")).toEqual({
      answer: "Choose Ask an expert.",
      topic: { id: "expert", q: "ask an expert a question", href: "/today?tour=start&chapter=practice" },
    });
    expect((await answerHow(fake({ topic_id: "made-up", answer: "Use the magic button." }), "q", "c")).topic).toBeNull();
    expect((await answerHow(fake(null, "cannot_complete_safely"), "q", "c")).answer).toMatch(/does not cover/);
  });
});
