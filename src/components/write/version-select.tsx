"use client";

import { useRouter } from "next/navigation";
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
    <select
      aria-label="Show version"
      value={current}
      onChange={(e) => {
        const v = Number(e.target.value);
        // Audit IX-25: switching versions drops an unsaved edit, so it asks first. The select is controlled, so Keep leaves it where it was.
        if (!confirmLeave()) return;
        router.push(`${basePath}?requirement=${requirementId}${v === latest ? "" : `&version=${v}`}`, { scroll: false });
      }}
      className="h-6 rounded-xs border border-transparent bg-transparent pr-1 text-table text-link hover:border-border-strong focus-visible:focus-ring"
    >
      {versions.map((v) => (
        <option key={v.version} value={v.version}>
          {v.version === latest ? `Version ${v.version}, latest` : `Show version ${v.version}`}
        </option>
      ))}
    </select>
  );
}
