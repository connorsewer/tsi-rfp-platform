import { policy, type PolicyStatus } from "@/config/policy";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";

/**
 * D-090. The few policy values a client component shows. A super admin may have approved or
 * changed them since the bundle was built, so the layout hands down the server's current ones
 * (`components/policy/policy-provider.tsx`); without it the code's proposals stand.
 */
export interface ClientPolicyValue<V = number | boolean> {
  value: V;
  status: PolicyStatus;
  approver: string;
}

const CLIENT_POLICY = {
  review_link_expiry_days: () => policy.sme.review_link_expiry_days,
  question_due_days: () => policy.sme.default_question_due_days,
  bulk_approve_max: () => policy.library.bulk_approve_max,
  effort_cap_hours: () => policy.decision.pre_decision_effort_cap_hours,
  team_features: () => ({ ...policy.workspace.team_features, value: teamFeaturesOn() }),
} as const;
export type ClientPolicyKey = keyof typeof CLIENT_POLICY;
type ValueOf<K extends ClientPolicyKey> = ReturnType<(typeof CLIENT_POLICY)[K]>["value"];
export type ClientPolicy = { [K in ClientPolicyKey]: ClientPolicyValue<ValueOf<K>> };

/** The value as this process holds it: laid over on the server, the code's proposal in a browser. */
export function clientPolicyValue<K extends ClientPolicyKey>(key: K): ClientPolicy[K] {
  const e = CLIENT_POLICY[key]();
  return { value: e.value, status: e.status, approver: e.approver } as ClientPolicy[K];
}

export function clientPolicy(): ClientPolicy {
  return Object.fromEntries((Object.keys(CLIENT_POLICY) as ClientPolicyKey[]).map((k) => [k, clientPolicyValue(k)])) as ClientPolicy;
}
