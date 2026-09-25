"use client";

import { useRouter } from "next/navigation";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { confirmLeave } from "@/components/tsi/unsaved-guard";

/** Every version stays; picking one pins it in the URL. Compare lands in Wave 2 (DiffView). */
export function VersionSelect({
  basePath,
  requirementId,
  versions,
  current,
}: {
  basePath: string;
  requirementId: string;
  versions: Array<{ version: number; status: string }>;
  current: number;
}) {
  const router = useRouter();
  if (versions.length < 2) return null;
  const latest = versions[0]?.version;
  return (
    <ChoiceSelect
      aria-label="Show version"
      value={String(current)}
      onValueChange={async (value) => {
        const v = Number(value);
        // Audit IX-25: switching versions drops an unsaved edit, so it asks first. The select is controlled, so Keep leaves it where it was.
        if (!(await confirmLeave())) return;
        router.push(`${basePath}?requirement=${requirementId}${v === latest ? "" : `&version=${v}`}`, { scroll: false });
      }}
      options={versions.map((v) => ({ value: String(v.version), label: v.version === latest ? `Version ${v.version}, latest` : `Version ${v.version}` }))}
      className="h-6 w-auto gap-1 border-transparent bg-transparent px-1 text-table text-link shadow-none hover:border-border-strong dark:bg-transparent"
    />
  );
}
