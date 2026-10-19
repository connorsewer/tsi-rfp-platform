import { PolicyView } from "@/components/policy/policy-view";
import { getDb } from "@/lib/domain/db";
import { editorFor } from "@/lib/policy/values";
import { policyPage } from "@/lib/policy/policy-page";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { approvePolicyAction, changePolicyAction, resetPolicyAction, retentionPreviewAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Policy · Signet" };
// The table reads its filters from the URL.
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/policy.md (WO-UI-29). The code proposes each value (src/config/policy.ts); a
 * super admin approves or changes it here (D-090).
 */
export default async function PolicyPage() {
  await showViewerTimes();
  const rows = policyPage(getDb());
  const edit = (await seesSuperAdminEdits())
    ? { editors: Object.fromEntries(rows.map((r) => [r.path, editorFor(r.path)])), approve: approvePolicyAction, change: changePolicyAction, reset: resetPolicyAction, previewRetention: retentionPreviewAction, me: (await me()).name }
    : null;
  return <PolicyView rows={rows} edit={edit} />;
}
