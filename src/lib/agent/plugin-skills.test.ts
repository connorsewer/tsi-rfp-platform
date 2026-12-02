import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policy } from "@/config/policy";
import { CARDS, MCP_INSTRUCTIONS } from "@/lib/agent/mcp-server";
import { instructionsOf, PLAYBOOKS } from "@/lib/agent/playbooks";
import { loadTeamRules, pluginSkills, SKILL_KEYS, skillFile, type TeamRules } from "./plugin-skills";

/** D-586: the plugins' skills are built from the app's own sources, so they cannot say something the app no longer does. */

const RULES: TeamRules = { neverBlockABid: "Never block rule.", plainEnglish: "Plain words rule.", houseStyle: "Lead-in rule." };

/** The frontmatter of a SKILL.md as a host reads it: key to raw value. */
function frontmatter(file: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(file);
  if (!m) throw new Error("no frontmatter");
  return Object.fromEntries(m[1].split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
}

const skill = (name: string, on = true) => {
  const s = pluginSkills(RULES, { actsOn: on }).find((x) => x.name === name);
  if (!s) throw new Error(`no skill ${name}`);
  return s;
};

describe("pluginSkills", () => {
  it("gives every skill a name and description that Claude and ChatGPT both accept, and only the keys claude.ai allows", () => {
    const skills = pluginSkills(RULES);
    expect(new Set(skills.map((s) => s.name)).size).toBe(skills.length);
    for (const s of skills) {
      const fm = frontmatter(skillFile(s));
      expect(Object.keys(fm).every((k) => (SKILL_KEYS as readonly string[]).includes(k))).toBe(true);
      expect(fm.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(fm.name.length).toBeLessThanOrEqual(64);
      expect(JSON.parse(fm.description).length).toBeGreaterThan(20);
      expect(JSON.parse(fm.description).length).toBeLessThanOrEqual(1024);
    }
  });

  it("carries every playbook, in the words the server serves with acts on and with acts off", () => {
    for (const on of [true, false]) {
      const body = skill("bid-workflow", on).body;
      for (const p of PLAYBOOKS) {
        expect(body).toContain(p.title);
        expect(body).toContain(instructionsOf(p, on));
      }
    }
  });

  it("starts from the server's own instructions, and adds what a card is only while acts are on", () => {
    expect(skill("signet-start", true).body).toContain(MCP_INSTRUCTIONS);
    expect(skill("signet-start", true).body).toContain(CARDS.trim());
    expect(skill("signet-start", false).body).not.toContain(CARDS.trim());
  });

  it("names every certification claim the policy blocks, read when the skills are built", () => {
    const body = skill("compliance-facts").body;
    for (const claim of policy.governance.blocked_certification_claims.value) expect(body).toContain(claim);
  });

  it("puts each team rule in its own skill", () => {
    expect(skill("never-block-a-bid").body).toContain(RULES.neverBlockABid);
    expect(skill("plain-english").body).toContain(RULES.plainEnglish);
    expect(skill("house-style").body).toContain(RULES.houseStyle);
  });
});

describe("loadTeamRules", () => {
  it("reads the repo's rule files", () => {
    const rules = loadTeamRules(join(process.cwd(), "docs/plugins/rules"));
    for (const text of Object.values(rules)) expect(text.length).toBeGreaterThan(100);
  });

  it("refuses a folder with a rule missing, so a build never ships an empty skill", () => {
    const dir = mkdtempSync(join(tmpdir(), "rules-"));
    try {
      writeFileSync(join(dir, "plain-english.md"), "Plain words.");
      expect(() => loadTeamRules(dir)).toThrow(/never-block-a-bid\.md/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
