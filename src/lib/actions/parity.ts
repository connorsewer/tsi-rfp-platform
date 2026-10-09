/**
 * D-181: parity is a build rule. Every exported server action serves a definition, so Ask, the
 * page and an outside agent run the same act, or it is left out here with the reason. Actions from
 * before WO-ask step 0a wait in `parity-baseline.ts` as "not yet"; `parity.test.ts` holds the tree
 * to all three lists.
 */

/** G-08: the platform's own controls are the operator's, by hand, never Ask's or an agent's. */
const OPERATOR = "the platform operator's control, which no Ask turn or agent key may run (G-08)";

/** Never an action: session mechanics a person does with their own hands, and the operator's controls. Keyed as the scan keys them. */
export const ASK_EXCLUDED: Record<string, string> = {
  "app/admin-actions.ts unlockAdmin": "the admin password is typed by a person into the page (D-075)",
  "app/sign-in/actions.ts signInAction": "signing in is the session itself",
  "app/sign-in/actions.ts signOutAction": "signing out is the session itself",
  "app/sign-in/actions.ts firstAdminAction": "making the first super admin happens once, before anyone can sign in",
  "app/sign-in/actions.ts acceptInviteAction": "accepting an invite is a person setting their own password",
  "app/settings/actions.ts saveTiers": OPERATOR,
  "app/settings/agents/actions.ts removeHookAction": OPERATOR,
  "app/settings/agents/actions.ts setHookAction": OPERATOR,
  "app/settings/agents/actions.ts testHookAction": OPERATOR,
  "app/settings/agents/actions.ts updateKeyAction": OPERATOR,
  "app/settings/crm/actions.ts runCrmWrite": OPERATOR,
  "app/settings/crm/actions.ts setCrmWriteAction": OPERATOR,
  "app/settings/system/backup-actions.ts backupNowAction": OPERATOR,
  "app/settings/system/backup-actions.ts checkBackupAction": OPERATOR,
  "app/settings/password-actions.ts changePasswordAction": "a person's own password, never Ask's (G-07a)",
  "app/settings/people/account-actions.ts erasePersonAction": "erasing a person is a super admin typing their name, never an AI act (G-11b)",
  "app/settings/people/account-actions.ts unlockAccountAction": "lifting a sign-in lock is a super admin's call on who was guessing, never an AI act (G-07a)",
};

/**
 * What the guard finds wrong, in words that say what to do. `actions` is the scan
 * (`scanServerActions`): each exported action, keyed "file name", with the definition it serves.
 */
export function parityProblems(input: { actions: Record<string, string | null>; defined: ReadonlySet<string>; excluded: Record<string, string>; notYet: readonly string[] }): string[] {
  const { actions, defined, excluded, notYet } = input;
  const waiting = new Set(notYet);
  const problems: string[] = [];
  for (const [key, served] of Object.entries(actions)) {
    if (served && !defined.has(served)) problems.push(`${key} serves "${served}", which no definition in lib/actions/registry.ts has.`);
    if (served && (excluded[key] || waiting.has(key))) problems.push(`${key} is defined now: take it off ${excluded[key] ? "ASK_EXCLUDED" : "the baseline"}.`);
    if (!served && !excluded[key] && !waiting.has(key))
      problems.push(`${key} has no definition. Define it with defineAction in lib/ and export it with serverAction("name", …), or list it in ASK_EXCLUDED with the reason.`);
  }
  for (const [key, reason] of Object.entries(excluded)) {
    if (!(key in actions)) problems.push(`${key} is in ASK_EXCLUDED but no longer exists.`);
    if (!reason.trim()) problems.push(`${key} is in ASK_EXCLUDED without a reason.`);
  }
  for (const key of notYet) if (!(key in actions)) problems.push(`${key} is on the baseline but no longer exists: take it off.`);
  return problems;
}
