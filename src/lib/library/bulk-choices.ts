import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { CONTENT_DOMAIN_KEYWORDS } from "@/lib/retrieve/domains";
import { RETIRE_SPEC, TRUST_CHOICE_SPEC, type TrustChoice, type TrustChoiceSpec } from "./trust-decision";

/** D-048. The choices a bulk change offers, with no database imports, so the Library page can read them. */

export const TOPICS = Object.keys(CONTENT_DOMAIN_KEYWORDS);
export const TAG_FIELDS = { topic: "domain_tags", lob: "line_of_business_tags" } as const;
export type TagField = keyof typeof TAG_FIELDS;
export const TAG_VALUES: Record<TagField, readonly string[]> = { topic: TOPICS, lob: LINE_OF_BUSINESS };

export const BULK_TRUST_CHOICES = ["approve_trusted", "approve_conditions", "return_review", "reference_only", "archive", "reject"] as const;
export type BulkTrustChoice = (typeof BULK_TRUST_CHOICES)[number];

/** Retiring an entry keeps it on the record and out of search and drafting; the entry's page offers it too. */
export const BULK_TRUST_SPEC: Record<BulkTrustChoice, TrustChoiceSpec> = { ...(TRUST_CHOICE_SPEC as Record<TrustChoice, TrustChoiceSpec>), archive: { ...RETIRE_SPEC, act: "Retire" } };
export const isApproval = (c: BulkTrustChoice) => c === "approve_trusted" || c === "approve_conditions";

/** Most entries one review link carries (recheck-packets.ts PACKET_MAX) and one Word copy holds. */
export const REVIEW_LINK_MAX = 50;
export const WORD_MAX = 300;
