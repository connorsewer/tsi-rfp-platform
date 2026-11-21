import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTION_GATES, OPEN, OPEN_FILES } from "./action-gates";
import { functions, gatesIn, scanActionGates, scanProblems, scanServerActions } from "./action-scan";
import { definitionGates } from "@/lib/actions/registry";

/**
 * Every server action checks who is acting: `acting()`, `writer()` or `superAdmin()`, called in
 * the action itself or in a helper in the same file that the action calls. A server action is a
 * public endpoint once the page that uses it ships, so a missing gate lets a viewer (or anyone
 * with the site password) run it.
 *
 * The tree is held to `ACTION_GATES`: the table says which gate each action reaches, and the
 * few that are deliberately open are listed with the reason.
 */
const isOpen = (key: string) => Boolean(OPEN[key]) || Boolean(OPEN_FILES[key.split(" ")[0]]);

describe("server action gates", () => {
  const scanned = scanActionGates(join(process.cwd(), "src"), definitionGates);

  it("finds the server actions, and reads every export of every action file", () => {
    expect(Object.keys(scanned).length).toBeGreaterThan(200);
    expect(scanProblems(join(process.cwd(), "src"))).toEqual([]);
  });

  it("gates every server action, or lists why it is open", () => {
    const offenders = Object.entries(scanned).filter(([key, gates]) => gates.length === 0 && !isOpen(key)).map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it("matches the table: every action's gate is the one recorded, and the table names no action that is gone", () => {
    expect(scanned).toEqual(ACTION_GATES);
  });

  it("keeps the operator's controls off Ask: no action that reaches operator() serves a definition", () => {
    const served = scanServerActions(join(process.cwd(), "src"));
    const offenders = Object.entries(scanned).filter(([key, gates]) => gates.includes("operator") && served[key]).map(([key]) => key);
    expect(offenders).toEqual([]);
    expect(Object.values(scanned).some((gates) => gates.includes("operator"))).toBe(true);
  });

  it("lists no open action that no longer exists or is now gated", () => {
    const stale = Object.keys(OPEN).filter((key) => !scanned[key] || scanned[key].length > 0);
    expect(stale).toEqual([]);
    const staleFiles = Object.keys(OPEN_FILES).filter((rel) => !Object.keys(scanned).some((key) => key.startsWith(`${rel} `)));
    expect(staleFiles).toEqual([]);
  });

  // Open means nobody is asked who they are, so only the doors that carry their own proof
  // stay open: signing in, a token in the link, the admin password, a person's own zone. A read
  // of record text or a model call is never one of them; it asks `reader()`.
  it("keeps open only the actions that carry their own proof", () => {
    expect(Object.keys(OPEN).sort()).toEqual([
      "app/admin-actions.ts unlockAdmin",
      "app/r/[token]/actions.ts finishDocumentAction",
      "app/r/[token]/actions.ts recordExpertAnswerAction",
      "app/r/[token]/actions.ts recordReviewAction",
      "app/r/[token]/actions.ts recordRouteAnswerAction",
      "app/r/[token]/actions.ts removeDocumentFileAction",
      "app/r/[token]/actions.ts replyOnLinkAction",
      "app/r/[token]/actions.ts saveDocumentAnswerAction",
      "app/r/[token]/actions.ts sendFileAction",
      "app/r/[token]/actions.ts sendGateFilesAction",
      "app/settings/rfp-view-actions.ts saveMyRfpViewAction",
      "app/settings/zone-actions.ts saveMyZoneAction",
      "app/sign-in/actions.ts acceptInviteAction",
      "app/sign-in/actions.ts firstAdminAction",
      "app/sign-in/actions.ts signInAction",
      "app/sign-in/actions.ts signOutAction",
    ]);
  });

  // D-554: keeper() lets any signed-in person, viewers included, change who writes or is the expert on
  // a Library item and how often it is checked. Nothing else: doing the check stays with writer().
  it("keeps keeper() to the writer, expert and check-cycle acts", () => {
    expect(
      Object.entries(scanned)
        .filter(([, gates]) => gates.includes("keeper"))
        .map(([key]) => key)
        .sort(),
    ).toEqual([
      "app/content/[id]/actions.ts assignOwner",
      "app/content/[id]/actions.ts setEntryRecheckAction",
      "app/content/[id]/actions.ts setEntryWriterAction",
      "app/content/actions.ts acceptEverySuggestedOwner",
      "app/content/actions.ts acceptSuggestedOwners",
      "app/content/bulk-actions.ts bulkOwner",
      "app/content/bulk-actions.ts bulkReviewDate",
      "app/content/bulk-actions.ts undoBulk",
      "app/rfps/[rfp_id]/drafting/registry/actions.ts setFactKeepingAct",
      "app/rfps/[rfp_id]/drafting/registry/actions.ts setFactOwnerAct",
      "app/rfps/[rfp_id]/drafting/registry/actions.ts setFactWriterAct",
    ]);
  });

  it("records an open action only with a reason", () => {
    const silent = Object.entries(ACTION_GATES).filter(([key, gates]) => gates.length === 0 && !isOpen(key)).map(([key]) => key);
    expect(silent).toEqual([]);
  });

  it("follows a gate through a local helper", () => {
    const code = `"use server";\nasync function actor() { return writer(); }\nexport async function a() { await actor(); }\nexport async function b() { return 1; }\n`;
    expect([...gatesIn(code)]).toEqual([
      ["a", ["writer"]],
      ["b", []],
    ]);
  });

  it("sees an action defined through a wrapper call, as Ask's registry will define them", () => {
    const code = `"use server";\nexport const a = serverAction({ run: async () => superAdmin() });\nexport const b = async () => acting();\n`;
    expect(functions(code).map((f) => f.name)).toEqual(["a", "b"]);
    expect([...gatesIn(code)]).toEqual([
      ["a", ["superAdmin"]],
      ["b", ["acting"]],
    ]);
  });

  it("reads the gate of `serverAction(\"name\", …)` from the definition it serves", () => {
    const code = `"use server";\nexport const a = serverAction(\n  "plan_add_task",\n  (rfp_id: string) => ({ rfp_id }),\n);\nexport const b = serverAction("bid_decision_revise", () => ({ rfp_id: "r" }));\nexport const c = serverAction("no_such_action", () => ({}));\n`;
    expect([...gatesIn(code, definitionGates)]).toEqual([
      ["a", ["writer"]],
      ["b", ["superAdmin"]],
      ["c", []],
    ]);
  });
});
