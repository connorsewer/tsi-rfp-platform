/**
 * The server actions from before WO-ask step 0a that have no definition yet ("not yet"). This list only
 * shrinks: convert an area to definitions and take its lines off; a new action is defined, never added
 * here (`parity.test.ts` fails on both). Sorted, keyed as `shell/action-scan.ts` keys them.
 *
 * The library's two link twins (createItemReviewLink, bulkSendForReview) took their own definitions
 * in slice B, `library_entry_review_link` and `library_review_packet_send`: their inputs differ from
 * `review_link_create` and `review_link_send_entries` (S2e-3), so neither is served unchanged.
 */
export const NOT_YET: readonly string[] = [
  // app/intake/actions.ts
  "app/intake/actions.ts addToRfp",
  "app/intake/actions.ts checkMailbox",
  "app/intake/actions.ts classify",
  "app/intake/actions.ts classifyWaiting",
  "app/intake/actions.ts convert",
  "app/intake/actions.ts createIntake",
  "app/intake/actions.ts review",
  "app/intake/actions.ts routeLinkAgain",
  // app/rfps/[rfp_id]/crm-actions.ts
  "app/rfps/[rfp_id]/crm-actions.ts createCrmRecordAction",
  // app/settings/crm/actions.ts
  "app/settings/crm/actions.ts runCrmSync",
  // app/settings/people/actions.ts
  "app/settings/people/actions.ts addPersonFromPicker",
  "app/settings/people/actions.ts createSubjectArea",
  "app/settings/people/actions.ts removeArea",
  "app/settings/people/actions.ts renameArea",
  "app/settings/people/actions.ts setAreaCover",
  // app/settings/system/portals/actions.ts
  "app/settings/system/portals/actions.ts runPortalWatch",
];
