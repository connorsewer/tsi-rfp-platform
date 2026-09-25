import { policy, type PolicyStatus } from "@/config/policy";

/**
 * D-090. The few policy values a client component shows. A super admin may have approved or
 * changed them since the bundle was built, so the layout hands down the server's current ones
 * (`components/policy/policy-provider.tsx`); without it the code's proposals stand.
 */
export interface ClientPolicyValue {
  value: number;
  status: PolicyStatus;
  approver: string;
}

const CLIENT_POLICY = {
  review_link_expiry_days: () => policy.sme.review_link_expiry_days,
  question_due_days: () => policy.sme.default_question_due_days,
  bulk_approve_max: () => policy.library.bulk_approve_max,
  effort_cap_hours: () => policy.decision.pre_decision_effort_cap_hours,
} as const;
export type ClientPolicyKey = keyof typeof CLIENT_POLICY;
export type ClientPolicy = Record<ClientPolicyKey, ClientPolicyValue>;

/** The value as this process holds it: laid over on the server, the code's proposal in a browser. */
export function clientPolicyValue(key: ClientPolicyKey): ClientPolicyValue {
  const e = CLIENT_POLICY[key]();
  return { value: e.value, status: e.status, approver: e.approver };
}

/** A plain snapshot for the layout to hand down. */
export function clientPolicy(): ClientPolicy {
  return Object.fromEntries((Object.keys(CLIENT_POLICY) as ClientPolicyKey[]).map((k) => [k, clientPolicyValue(k)])) as ClientPolicy;
}
