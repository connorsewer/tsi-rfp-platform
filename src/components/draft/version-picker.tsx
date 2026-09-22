"use client";

import { useRouter } from "next/navigation";

/**
 * Version history. A native select: it is already keyboard- and
 * screen-reader-correct, and every option is one URL.
 */
export function VersionPicker({
  basePath,
  requirementId,
  versions,
  current,
}: {
  basePath: string;
  requirementId: string;
  versions: Array<{ version: number; created_at: string; status: string }>;
  current: number;
}) {
  const router = useRouter();
  if (versions.length < 2) return null;

  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Version</span>
      <select
        className="h-8 rounded-md border border-border bg-card px-2 text-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
        value={current}
        onChange={(e) => router.push(`${basePath}?requirement=${requirementId}&version=${e.target.value}`)}
      >
        {versions.map((v) => (
          <option key={v.version} value={v.version}>
            {`v${v.version} · ${new Date(v.created_at).toLocaleDateString()}`}
          </option>
        ))}
      </select>
    </label>
  );
}
