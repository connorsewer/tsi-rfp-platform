/**
 * `npm run plugins:build -- <plugin-dir> --acts-on|--acts-off`
 *
 * D-586. Writes the skills the Signet plugins carry into <plugin-dir>/skills/<name>/SKILL.md, from
 * the app's own sources and `docs/plugins/rules/` (`src/lib/agent/plugin-skills.ts`). <plugin-dir> is a
 * plugin folder in the signet-plugins repo: it must already hold a plugin manifest, so the build
 * never empties the skills of a folder that is not a Signet plugin.
 *
 * `--acts-on` or `--acts-off` must match AGENT_ACTS on the server the plugin connects to, so the
 * skills name only tools that server serves (D-189). Policy is read from `src/config/policy.ts`,
 * with no database.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadTeamRules, pluginSkills, skillFile } from "@/lib/agent/plugin-skills";

const MANIFESTS = [".claude-plugin/plugin.json", "plugin.json", ".codex-plugin/plugin.json"];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--"));
const on = args.includes("--acts-on");
if (!out || on === args.includes("--acts-off")) fail("Usage: npm run plugins:build -- <plugin-dir> --acts-on|--acts-off (as AGENT_ACTS is on the server).");
const root = resolve(out);
if (!MANIFESTS.some((m) => existsSync(join(root, m)))) fail(`${root} holds no plugin manifest (${MANIFESTS.join(", ")}). Name a Signet plugin folder.`);

const skills = pluginSkills(loadTeamRules(resolve("docs/plugins/rules")), { actsOn: on });
const dir = join(root, "skills");
// The folder holds only built skills, so a skill removed here leaves the plugin too.
rmSync(dir, { recursive: true, force: true });
for (const s of skills) {
  mkdirSync(join(dir, s.name), { recursive: true });
  writeFileSync(join(dir, s.name, "SKILL.md"), skillFile(s));
}
console.log(`Wrote ${skills.length} skills (acts ${on ? "on" : "off"}) to ${dir}: ${skills.map((s) => s.name).join(", ")}.`);
