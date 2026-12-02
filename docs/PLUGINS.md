# Signet plugins

Signet has plugins for Claude and ChatGPT (D-586). The Signet MCP server at `/api/mcp` does all the work. A plugin only tells the host where the server is and gives the model a few skills.

## Where things live

| What | Where |
|---|---|
| The server, its tools and prompts | `src/lib/agent/` (this repo) |
| The skills' sources | `src/lib/agent/plugin-skills.ts`, `docs/plugins/rules/` (this repo) |
| Plugin manifests, the built skills, install steps | the `signet-plugins` repo |

## The skills

| Skill | Built from |
|---|---|
| `signet-start` | `MCP_INSTRUCTIONS` and `CARDS` in `src/lib/agent/mcp-server.ts` |
| `bid-workflow` | `PLAYBOOKS` in `src/lib/agent/playbooks.ts` |
| `never-block-a-bid` | `docs/plugins/rules/never-block-a-bid.md` (D-545) |
| `house-style` | `docs/plugins/rules/house-style.md` (D-424, D-514) |
| `plain-english` | `docs/plugins/rules/plain-english.md` |
| `compliance-facts` | `blocked_certification_claims` in `src/config/policy.ts` |

Never edit a skill in the plugins repo. Change its source here, then build.

## Build

```
npm run plugins:build -- ../signet-plugins/plugins/signet --acts-on
```

The folder must already hold a plugin manifest. The build writes `skills/<name>/SKILL.md` and removes skills that are no longer built. Pass `--acts-on` or `--acts-off` to match AGENT_ACTS on live, so the skills name only tools the server serves. Commit the result in `signet-plugins` with a new version number.

## Sign-in

- Claude Code: each person's agent key from Settings › Agents, entered once when the plugin is turned on.
- ChatGPT and claude.ai: OAuth, a later proposal. Until then these hosts cannot connect.
