"use client";

import { hideChecklistAction } from "@/app/onboarding-actions";
import type { ChecklistItem } from "@/lib/tour/checklist";
import { ChecklistCard } from "./checklist-card";

/**
 * D-133. A person's first few acts, on Today until they're done or hidden. Each row opens where
 * the act happens and ticks itself once the person has done it; the list records nothing.
 */
export function GettingStartedCard({ items }: { items: ChecklistItem[] }) {
  return <ChecklistCard title="Getting started" note="Each one ticks itself when you do it." steps={items} hide={() => void hideChecklistAction()} />;
}
