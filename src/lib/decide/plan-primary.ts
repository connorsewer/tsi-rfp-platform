export type PlanPrimary = "confirm" | "tier" | "pursue" | "owner" | "assign" | "draft" | null;

export function planPrimary(p: {
  canConfirm: boolean;
  needsTier: boolean;
  needsPursue: boolean;
  needsOwner: boolean;
  unassigned: number;
  hasPlan: boolean;
}): PlanPrimary {
  if (p.canConfirm) return "confirm";
  if (p.needsTier) return "tier";
  if (p.needsPursue) return "pursue";
  if (p.needsOwner) return "owner";
  if (p.unassigned > 0) return "assign";
  return p.hasPlan ? null : "draft";
}
