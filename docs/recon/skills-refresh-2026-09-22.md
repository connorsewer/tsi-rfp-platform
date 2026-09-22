# Skills refresh — 2026-09-22

Checked every UI/design skill used by the TSI RFX Platform build against its upstream source and updated what was stale.

## Global skills (`~/.claude/skills/*` → symlinks into `~/.agents/skills/*`, managed by the `skills` CLI)

| Skill | Path | Method | Local version before | Upstream | Action | Notes |
|---|---|---|---|---|---|---|
| `impeccable` | `~/.agents/skills/impeccable` (symlinked from `~/.claude/skills/impeccable`) | `skills` CLI, source `pbakaus/impeccable` | v4.3.1, hash `de1582a…` | v4.3.1, same content | **No action — already current** | Connor's hunch was wrong: SKILL.md diffs byte-identical against `raw.githubusercontent.com/pbakaus/impeccable/main/...`, and the full file tree (`agents/`, `reference/`, `scripts/`, incl. `scripts/VERSION`) matches upstream exactly. `skills update` also reported no change available. |
| `ui-ux-pro-max` | `~/.agents/skills/ui-ux-pro-max` (symlinked) | `skills` CLI, source `nextlevelbuilder/ui-ux-pro-max-skill` | hash `f0415e8…`, updated 2026-09-13 | newer commit | **Updated** — `npx skills update ui-ux-pro-max -g -y` pulled it; new hash `d2b30f8…` | See duplicate-install note below. |
| `design-taste-frontend` | `~/.agents/skills/design-taste-frontend` (symlinked) | `skills` CLI, source `Leonxlnx/taste-skill` (`skills/taste-skill/SKILL.md`) | hash `a6d128e…`, updated 2026-07-13 | same | No action — already current | `skills update` checked this source and found nothing to pull. |
| `high-end-visual-design` | `~/.agents/skills/high-end-visual-design` (symlinked) | `skills` CLI, source `Leonxlnx/taste-skill` (`skills/soft-skill/SKILL.md`) | hash `1b59434…`, updated 2026-07-13 | same | No action — already current | Same upstream repo as `design-taste-frontend`; one `update` check covered both. |
| `emil-design-eng` | `~/.agents/skills/emil-design-eng` (symlinked) | `skills` CLI, source `emilkowalski/skills` | updated 2026-09-20 | same | No action — already current | |
| `improve-animations` | `~/.agents/skills/improve-animations` (symlinked) | `skills` CLI, source `emilkowalski/skills` | updated 2026-09-20 | same | No action — already current | |
| `vercel-react-best-practices` | `~/.agents/skills/vercel-react-best-practices` (symlinked) | `skills` CLI, source `vercel-labs/agent-skills` | updated 2026-06-01 (looked stale by date alone) | same | No action — already current | `updatedAt` is old because nothing changed upstream since Feb, not because the sync skipped it — `skills update` re-checked the source and confirmed no diff. |
| `vercel-composition-patterns` | `~/.agents/skills/vercel-composition-patterns` (symlinked) | `skills` CLI, source `vercel-labs/agent-skills` | updated 2026-06-01 | same | No action — already current | Same source/commit as above. |
| `tsi-design-system` | `~/.claude/skills/tsi-design-system` (real dir, not a symlink) | Connor's own skill — not tracked in `~/.agents/.skill-lock.json`, no upstream repo | n/a | n/a | **No upstream to check — skipped by design** | Not in scope for a version compare; it's TSI's own IP, maintained by hand. |

## Plugin (checked separately)

| Skill/plugin | Path | Method | Notes |
|---|---|---|---|
| `ui-ux-pro-max` (plugin) | `~/.claude/plugins/cache/ui-ux-pro-max-skill/ui-ux-pro-max/2.13.0` | Claude Code plugin, marketplace `ui-ux-pro-max-skill` | **Needs Connor.** This is a second, separate install of the same skill (`nextlevelbuilder/ui-ux-pro-max-skill`) — a plugin-cached copy at v2.13.0 (`lastUpdated` 2026-08-09), distinct from the `skills`-CLI copy in `~/.agents/skills/ui-ux-pro-max` that this refresh just updated. `claude plugin update` needs an interactive session to confirm, so it wasn't run here. Two copies of the same skill can drift and it's unclear which one Claude Code actually loads when both are present — worth Connor deciding whether to drop one. |
| `frontend-design` | `~/.claude/plugins/cache/claude-plugins-official/frontend-design/c447c3207a42` | Claude Code plugin, marketplace `claude-plugins-official` | In scope per the task ("if present") — it's a plugin, not a skills-CLI skill. `lastUpdated` 2026-09-20 (rolling cache shared with several other official skills, auto-refreshed same as `context7`/`superpowers`/`playwright`). Already current; no action taken. |

## Repo skills — `~/projects/tsi-rfp-platform/.claude/skills/*` (from ui-skills.com)

| Skill | Path | Method | Action | Notes |
|---|---|---|---|---|
| `interface-design` | `.claude/skills/interface-design/SKILL.md` | `npx ui-skills get interface-design` | No action — already current | Byte-identical to `npx ui-skills get interface-design` output. Installed yesterday (2026-09-21). |
| `baseline-ui` | `.claude/skills/baseline-ui/SKILL.md` | `npx ui-skills get baseline-ui` | No action — already current | Byte-identical. |
| `web-design-guidelines` | `.claude/skills/web-design-guidelines/SKILL.md` | `npx ui-skills get vercel-labs/web-design-guidelines` | No action — already current | The bare slug `web-design-guidelines` is ambiguous upstream (two candidates: `vercel-labs/web-design-guidelines` and `antfu/web-design-guidelines`); local frontmatter (`author: vercel`) confirms it's the `vercel-labs` one, and that fetch is byte-identical to local. |
| `fixing-accessibility` | `.claude/skills/fixing-accessibility/SKILL.md` | `npx ui-skills get fixing-accessibility` | No action — already current | Only diff was a missing trailing newline on the upstream fetch; content identical, not a real update. |

## Catalog

Regenerated: `python3 ~/.claude/bin/skills-catalog.py` → 322 entries (92 on, 230 off, 52 used in 90d).

## Needs Connor

1. **Duplicate `ui-ux-pro-max` install** (plugin cache vs. `skills`-CLI symlink) — decide which one to keep, since they can now drift independently. This refresh only updated the `skills`-CLI copy.
2. **Plugin update check for `ui-ux-pro-max` plugin and `frontend-design`** wasn't run — `claude plugin update <name>` needs an interactive session/confirmation this non-interactive run couldn't provide. `frontend-design`'s cache timestamp suggests it's on a rolling auto-refresh already; the `ui-ux-pro-max` plugin (last refreshed 2026-08-09) may not be.

No network fetches failed during this pass.
