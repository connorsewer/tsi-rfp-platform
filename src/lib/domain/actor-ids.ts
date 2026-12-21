/* Pure: no database or server import, so a client component can read who acted from an id. */

/**
 * The first part of Signet's own ids (`module.function`): every `src/lib` folder, plus the few that are not
 * one. A person's sign-in id never starts with one, so it can never be read as Signet's or an agent's.
 * `actor-kind.test.ts` holds this to the folders.
 */
export const MODULE_PREFIXES: ReadonlySet<string> = new Set([
  "actions", "activity", "agent", "ai-gateway", "ask-notes", "ask", "attached", "auth", "backup", "chain", "changes", "comments", "crm",
  "decide", "deps", "design", "domain", "draft", "email", "evals", "evidence", "exhibits", "export", "extract", "facts", "feedback",
  "format", "freshness", "go-no-go", "governance", "ingest", "insights", "intake", "keys", "library", "log", "media", "outcomes",
  "people", "policy", "portals", "radar", "retention", "retrieve", "review", "rfp", "settings", "shell", "text", "time", "today",
  "tour", "tsi", "write", "confidential", "forms", "measures", "proc", "walk", "scripts", "system", "former", "jobs", "response",
]);
export const startsWithModule = (actor_id: string) => MODULE_PREFIXES.has(actor_id.split(".")[0]) && actor_id.includes(".");
