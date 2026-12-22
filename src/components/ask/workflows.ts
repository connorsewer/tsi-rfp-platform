"use client";

import { useEffect, useState } from "react";

/** GET /api/ask/workflows. */
export interface WorkflowRow {
  slash: string;
  label: string;
  says: string;
}

export function workflowsMatching(
  rows: readonly WorkflowRow[],
  query: string,
): WorkflowRow[] {
  const q = query.toLowerCase();
  return rows.filter(
    (w) =>
      w.slash.slice(1).toLowerCase().startsWith(q) ||
      w.label
        .toLowerCase()
        .split(/\s+/)
        .some((word) => word.startsWith(q)),
  );
}

/** The server checks the same list again when a workflow is sent, so this list only draws the menu. */
export function useWorkflows(path: string): WorkflowRow[] | null {
  const [rows, setRows] = useState<{
    path: string;
    rows: WorkflowRow[];
  } | null>(null);
  useEffect(() => {
    let current = true;
    fetch(`/api/ask/workflows?path=${encodeURIComponent(path)}`, {
      cache: "no-store",
    })
      .then((res) =>
        res.ok ? (res.json() as Promise<{ workflows?: unknown }>) : null,
      )
      .then((body) => {
        if (!current || !Array.isArray(body?.workflows)) return;
        setRows({
          path,
          rows: body.workflows.filter(
            (w): w is WorkflowRow =>
              typeof w?.slash === "string" &&
              typeof w?.label === "string" &&
              typeof w?.says === "string",
          ),
        });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [path]);
  return rows?.path === path ? rows.rows : null;
}
