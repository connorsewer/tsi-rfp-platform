"use client";

import { FactsRegistryView } from "./facts-registry";
import { KEEPING_PICKERS } from "./fact-keeping";

/**
 * D-534. Library › Facts: the registry view with its keeping columns, whose pickers are a super admin's in-place acts.
 * The RFP's Facts registry tab draws the same view without them, so its page never reaches those acts.
 */
export function LibraryFactsView({ canEdit, ...props }: Omit<React.ComponentProps<typeof FactsRegistryView>, "keeping" | "rfpId"> & { canEdit: boolean }) {
  return <FactsRegistryView {...props} rfpId={null} keeping={{ canEdit, pickers: KEEPING_PICKERS }} />;
}
