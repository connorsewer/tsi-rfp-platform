"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { SettingRow } from "@/components/tsi/setting-row";
import { Segmented } from "@/components/tsi/sub-nav";
import type { RfpView } from "@/lib/domain/enums";
import { saveMyRfpViewAction } from "./rfp-view-actions";

/** D-516. Lite or Full, for this person alone. Saves when picked, like the time zone. */
export function RfpViewForm({ mine }: { mine: RfpView }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <ul>
      <SettingRow label="How RFPs open" help="Lite shows five tabs over the same pages.">
        <Segmented
          label="How RFPs open"
          value={mine}
          options={[
            { value: "full", label: "Full" },
            { value: "lite", label: "Lite" },
          ]}
          onValueChange={(v) =>
            v !== mine &&
            !pending &&
            start(async () => {
              const r = await saveMyRfpViewAction(v);
              toast(r.message);
              if (r.ok) router.refresh();
            })
          }
        />
      </SettingRow>
    </ul>
  );
}
