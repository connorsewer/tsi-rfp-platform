"use client";

import { useEffect, useState } from "react";

/** A workflow the "/" menu offers (S2d-4's GET /api/ask/workflows): its slash, its name, and the words it sends. */
export interface WorkflowRow {
  slash: string;
  label: string;
  says: string;
}

/** R5b-2: the workflows whose slash or name starts with what was typed after "/", in the server's order. */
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

/**
 * R5b-2: what "/" offers this person on this page, read again when the page changes; null until read
 * or when it can't be. The server decides by who they are and where they stand, and checks the same
 * list again when a workflow is sent, so this list only draws the menu.
 */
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
  // A list read for another page is never offered on this one.
  return rows?.path === path ? rows.rows : null;
}
