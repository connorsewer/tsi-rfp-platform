import type { Entity } from "@/lib/domain/enums";
import { STATUS_WORDS, type CertificationStatus } from "@/lib/governance/standards";
import { COMPANY } from "@/lib/rfp/entity";

type Side = { certification?: { status: CertificationStatus } | null } | null | undefined;
type Meta = { label?: string; company?: string; before?: Side; after?: Side };

/**
 * D-602 (Design): how Activity names a change to a company's own certification set, so a reader sees which
 * set it was: "Set SOC 2 Type II to Held for TSI Canada", "Took SOC 2 Type II off TSI Canada's set". Null
 * for any other company value, which keeps the event's own label.
 */
export function companyCertificationWords(metadata: unknown): string | null {
  const m = (metadata ?? {}) as Meta;
  const company = m.company && m.company in COMPANY ? COMPANY[m.company as Entity] : null;
  if (!company || !m.label) return null;
  const after = m.after?.certification;
  if (after) return `Set ${m.label} to ${STATUS_WORDS[after.status]} for ${company}`;
  return m.before?.certification ? `Took ${m.label} off ${company}'s set` : null;
}
