import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { policy } from "@/config/policy";
import { CARDS, MCP_INSTRUCTIONS } from "@/lib/agent/mcp-server";
import { instructionsOf, PLAYBOOKS } from "@/lib/agent/playbooks";
import { agentActsOn } from "@/lib/agent/switch";

/**
 * D-586. The skills the Signet plugins for Claude and ChatGPT carry. Each one is built from the
 * app's own sources (the MCP server's instructions, the playbooks, the policy) or from the team
 * rules in `docs/plugins/rules/`, never typed into the plugin by hand. The plugins live in their
 * own repo; `scripts/build-plugins.ts` writes these files there.
 */

export interface PluginSkill {
  name: string;
  /** When the model should use it. Hosts read only this until the skill is used. */
  description: string;
  body: string;
}

/** The team rules that live in `docs/plugins/rules/`, one file each. */
export interface TeamRules {
  neverBlockABid: string;
  plainEnglish: string;
  houseStyle: string;
}

const RULE_FILES: Record<keyof TeamRules, string> = {
  neverBlockABid: "never-block-a-bid.md",
  plainEnglish: "plain-english.md",
  houseStyle: "house-style.md",
};

/** The frontmatter keys every host takes: claude.ai refuses a skill with any other key. */
export const SKILL_KEYS = ["name", "description", "license", "compatibility", "metadata", "allowed-tools"] as const;

export function loadTeamRules(dir: string): TeamRules {
  const read = (file: string) => {
    const path = join(dir, file);
    if (!existsSync(path)) throw new Error(`The team rule ${file} is missing from ${dir}.`);
    return readFileSync(path, "utf8").trim();
  };
  return { neverBlockABid: read(RULE_FILES.neverBlockABid), plainEnglish: read(RULE_FILES.plainEnglish), houseStyle: read(RULE_FILES.houseStyle) };
}

function bidWorkflow(on: boolean): string {
  const parts = PLAYBOOKS.map((p) => `## ${p.title}\n\n_${p.when}._\n\n${instructionsOf(p, on)}`);
  return [
    "Signet runs each bid from intake to debrief. These are the TSI playbooks, in the order the work happens. Each one is also an MCP prompt on the Signet server.",
    ...parts,
  ].join("\n\n");
}

function complianceFacts(): string {
  // Read when the skills are built (rules.ts rule 9); the list itself changes only in src/config/policy.ts.
  const blocked = policy.governance.blocked_certification_claims.value;
  return [
    ["Never write any of these claims, in any wording, in an answer, a summary or a message:", ...blocked.map((c) => `- ${c}`)].join("\n"),
    "Signet refuses to approve an answer that holds one of them.",
    "An answer may always say TSI aligns with a standard it does not hold (\"TSI aligns with HITRUST\"), then name the controls TSI holds. Never say TSI is certified in, accredited for or holds a standard Signet's facts do not list as held.",
    "Take every certification and every company fact (headcount, years, locations, figures) from Signet's facts through the Signet tools, never from memory. Where Signet has no fact, write a [To confirm: ...] blank and say what is missing.",
  ].join("\n\n");
}

/** Every skill the plugins carry. `actsOn` follows the live switch, so the words match the tools the server serves (D-189). */
export function pluginSkills(rules: TeamRules, opts: { actsOn?: boolean } = {}): PluginSkill[] {
  const on = opts.actsOn ?? agentActsOn();
  return [
    {
      name: "signet-start",
      description: "Read first for any request about TSI bids, RFPs, proposals or answers in Signet. Says how the Signet tools work and what only a person may do.",
      body: [MCP_INSTRUCTIONS, ...(on ? [CARDS.trim()] : [])].join("\n\n"),
    },
    {
      name: "bid-workflow",
      description: "Use when running any step of a TSI bid in Signet: the morning brief, intake, drafting, addenda, buyer answers, experts, final QA, the outcome.",
      body: bidWorkflow(on),
    },
    {
      name: "never-block-a-bid",
      description: "Use whenever a check, sign-off or open item could stop work on a TSI bid. Signet never blocks a bid; it records what is open and moves on.",
      body: rules.neverBlockABid,
    },
    {
      name: "house-style",
      description: "Use when drafting, revising or reviewing an answer that goes to a buyer in a TSI proposal: lead-in, part headings, naming TSI, blanks.",
      body: rules.houseStyle,
    },
    {
      name: "plain-english",
      description: "Use for any text a TSI person or buyer reads: messages, notes, answers and summaries. Plain words, no idioms, no contractions.",
      body: rules.plainEnglish,
    },
    {
      name: "compliance-facts",
      description: "Use for any answer about TSI security, certifications, ISO 27001, HITRUST, or company facts and figures.",
      body: complianceFacts(),
    },
  ];
}

/** A skill as a SKILL.md file. Values are JSON strings, which every YAML reader takes as quoted text. */
export function skillFile(s: PluginSkill): string {
  return `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.body}\n`;
}
