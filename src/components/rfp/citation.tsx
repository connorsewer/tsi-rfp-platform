"use client";

import { useQueryState } from "nuqs";
import { LINK_INLINE } from "@/components/tsi/text-link";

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
      className={LINK_INLINE}
    >
      {children ?? locator}
    </button>
  );
}
