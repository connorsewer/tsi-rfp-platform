import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentDoor } from "@/lib/agent/acts";
import { CONFIRM_REASON, HUMAN_LINE, isHumanWord, NO_WAY_BACK_YET, RULE_12 } from "./human-word";
import { definitions } from "./registry";

// D-570: every confirm act names why it waits for a person's press.
describe("why each confirm act waits for a person (D-570)", () => {
  const confirms = definitions().filter((d) => d.class === "confirm");

  it("names a reason for every confirm act, and only for confirm acts", () => {
    const named = new Set(Object.keys(CONFIRM_REASON));
    expect(confirms.map((d) => d.name).filter((n) => !named.has(n)), "a confirm act with no reason: add it to CONFIRM_REASON").toEqual([]);
    const byName = new Map(definitions().map((d) => [d.name, d]));
    for (const n of named) expect(byName.get(n)?.class, `${n} is named but is not a confirm act: take it off CONFIRM_REASON`).toBe("confirm");
  });

  it("uses only the reasons it lists", () => {
    const reasons = new Set<string>([...Object.keys(RULE_12), ...Object.keys(HUMAN_LINE), NO_WAY_BACK_YET]);
    for (const [act, r] of Object.entries(CONFIRM_REASON)) expect(reasons.has(r), act).toBe(true);
  });

  it("names rule 12 as AGENTS.md lists it, ten acts", () => {
    const rule = readFileSync("AGENTS.md", "utf8").match(/^12\. \*\*The always-human list stays human:\*\* ([^.]+)\./m)?.[1];
    expect(rule?.split(", ")).toHaveLength(Object.keys(RULE_12).length);
  });

  it("gives an agent's key no run of a person's word, whatever its lanes", () => {
    for (const d of confirms.filter((c) => isHumanWord(c.name))) expect(agentDoor(d, new Set(["read", "work", "propose", "ask"] as const), "writer"), d.name).not.toBe("runs");
  });
});
