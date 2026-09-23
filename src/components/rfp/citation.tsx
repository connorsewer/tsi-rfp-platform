"use client";

import { useQueryState } from "nuqs";

/**
 * Opens a locator in the evidence panel (`?ev=chunk:<package_item_id>:<locator>`)
 * instead of leaving the page, so the reader keeps their place. `rfpId` stays in the
 * signature for the pages that still pass it.
 */
export function Citation({
  packageItemId,
  locator,
  children,
}: {
  rfpId?: string;
  packageItemId: string;
  locator: string;
  children?: React.ReactNode;
}) {
  const [, setEv] = useQueryState("ev");
  return (
    <button
      type="button"
      onClick={() => void setEv(`chunk:${packageItemId}:${locator}`)}
      className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link focus-visible:outline-2 focus-visible:outline-focus"
    >
      {children ?? locator}
    </button>
  );
}
