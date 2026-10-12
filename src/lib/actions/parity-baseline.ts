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
];
