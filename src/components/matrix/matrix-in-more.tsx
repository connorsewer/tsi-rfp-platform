"use client";

import Link from "@/components/ui/link";
import { InMore } from "@/components/tsi/list-toolbar";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/**
 * D-376 (amends D-332). Triage › Requirements: the compliance matrix is an item in the list toolbar's More, not a line
 * over the list (Connor, 4 Nov). It says whether the response carries one and opens Draft › Compliance matrix, where the
 * switch is (rule 6: one act, one home). Draft › Proposal keeps its line (MatrixSwitchLine).
 */
export function MatrixInMore({ rfpId, on, empty, canWrite }: { rfpId: string; on: boolean; empty: boolean; canWrite: boolean }) {
  const words = on ? (empty ? "Compliance matrix: on, every row left out" : "Compliance matrix: in the response") : canWrite ? "Include a compliance matrix" : "Compliance matrix: not in the response";
  return <InMore item={() => <DropdownMenuItem render={<Link href={`/rfps/${rfpId}/drafting/matrix`} />}>{words}</DropdownMenuItem>} />;
}
