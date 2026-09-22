import { PolicyTable } from "@/components/rfp/policy-table";
import { PageHeader, Panel } from "@/components/rfp/page-header";
import { policyEntries } from "@/config/policy";

export const metadata = { title: "Policy · TSI RFX platform" };

export default function PolicyPage() {
  const rows = policyEntries();
  return (
    <>
      <PageHeader
        title="Policy"
        lede="Every value below is configuration, not an approved rule. Values change in src/config/policy.ts. Nothing here is approved; each row names who must approve it."
      />
      <Panel className="overflow-x-auto" scrollLabel="Policy values table">
        <PolicyTable rows={rows} />
      </Panel>
    </>
  );
}
