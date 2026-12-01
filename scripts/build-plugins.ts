/**
 * `npm run plugins:build -- <out-dir> [--acts-off]`
 *
 * D-586. Writes the skills the Signet plugins carry into <out-dir>/skills/<name>/SKILL.md, from
 * the app's own sources and `docs/plugins/rules/` (`src/lib/plugins/skills.ts`). <out-dir> is the
 * plugin folder in the signet-plugins repo; the Claude and ChatGPT packages there share it.
 *
 * The words follow live, where AGENT_ACTS is on; `--acts-off` writes them for a server with it
 * off. Policy is read from `src/config/policy.ts` as written, with no database: a claim a super
 * admin adds on /policy reaches the plugins once it is in that file.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadTeamRules, pluginSkills, skillFile } from "@/lib/plugins/skills";

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--"));
if (!out) {
  console.error("Name the plugin folder to write into: npm run plugins:build -- <out-dir>");
  process.exit(1);
}

const skills = pluginSkills(loadTeamRules(resolve("docs/plugins/rules")), { actsOn: !args.includes("--acts-off") });
const dir = join(resolve(out), "skills");
// The folder holds only built skills, so a skill removed here leaves the plugin too.
rmSync(dir, { recursive: true, force: true });
for (const s of skills) {
  mkdirSync(join(dir, s.name), { recursive: true });
  writeFileSync(join(dir, s.name, "SKILL.md"), skillFile(s));
}
console.log(`Wrote ${skills.length} skills to ${dir}: ${skills.map((s) => s.name).join(", ")}.`);
