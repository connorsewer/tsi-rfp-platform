import { PolicyView } from "@/components/policy/policy-view";
import { policyEntries } from "@/config/policy";
import { policyView } from "@/lib/policy/policy-view";

export const metadata = { title: "Policy · TSI RFX" };
// The table reads its filters from the URL.
export const dynamic = "force-dynamic";

/** docs/ui/pages/policy.md (WO-UI-29). Static: the values live in src/config/policy.ts. */
export default function PolicyPage() {
  return <PolicyView rows={policyView(policyEntries())} />;
}
