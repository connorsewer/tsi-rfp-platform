"use client";

import { useRouter } from "next/navigation";
import { ChoiceSelect } from "@/components/tsi/choice-select";

/**
 * The review queue's view filter as one select that names the current choice and its count
 * (DESIGN.md rules 7 and 16: five segments wrapped to two rows in the 352 px queue column).
 * Each option is a link target; choosing one goes there.
 */
export function ReviewViews({ options, value }: { options: { value: string; label: string; href: string }[]; value: string }) {
  const router = useRouter();
  return (
    <ChoiceSelect
      aria-label="Views"
      value={value}
      onValueChange={(v) => {
        const to = options.find((o) => o.value === v);
        if (to) router.push(to.href);
      }}
      options={options.map((o) => ({ value: o.value, label: o.label }))}
    />
  );
}
