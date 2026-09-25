import { ChecklistCard, type ChecklistStep } from "./checklist-card";

export type SetupStep = ChecklistStep & { detail: string };

/**
 * Flow review FX-05: a new workspace's first three steps, on Today until all three are done.
 * Each row opens the page where that step happens; nothing here records anything.
 */
export function SetupCard({ steps }: { steps: SetupStep[] }) {
  return <ChecklistCard title="Set up the workspace" note={`This goes away once all ${steps.length} are done.`} steps={steps} />;
}
