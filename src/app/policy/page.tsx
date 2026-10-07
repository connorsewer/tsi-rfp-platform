import { PolicyView } from "@/components/policy/policy-view";
import { policyEntries } from "@/config/policy";
import { getDb } from "@/lib/domain/db";
import { accounts, people } from "@/lib/domain/schema";
import { editorFor, proposedValue } from "@/lib/policy/values";
import { policyView } from "@/lib/policy/policy-view";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { eq } from "drizzle-orm";
import { approvePolicyAction, changePolicyAction, resetPolicyAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Policy · TSI RFX" };
// The table reads its filters from the URL.
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/policy.md (WO-UI-29). The code proposes each value (src/config/policy.ts); a
 * super admin approves or changes it here (D-090).
 */
export default async function PolicyPage() {
  await showViewerTimes();
  const db = getDb();
  const roster = new Map(
    db
      .select({ actor_id: accounts.actor_id, name: people.name })
      .from(accounts)
      .innerJoin(people, eq(people.person_id, accounts.person_id))
      .all()
      .map((r) => [r.actor_id, r.name]),
  );
  const rows = policyView(policyEntries(), { nameOf: (id) => actorName(id, roster), proposedOf: proposedValue });
  const edit = (await seesSuperAdminEdits())
    ? { editors: Object.fromEntries(rows.map((r) => [r.path, editorFor(r.path)])), approve: approvePolicyAction, change: changePolicyAction, reset: resetPolicyAction, me: (await me()).name }
    : null;
  return <PolicyView rows={rows} edit={edit} />;
}
