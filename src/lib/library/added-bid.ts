/**
 * Bids added from the app are filed under this folder name, which no download has, so the Inbox can
 * offer their new answers without offering every unmatched piece of the past-year import.
 */
export const ADDED_BID_PREFIX = "Added in Signet/";

export const isAddedBid = (bid_key: string): boolean => bid_key.startsWith(ADDED_BID_PREFIX);

/** One bid per buyer and day, so its response and its executive summary count as one bid, and adding a file again finds its pieces. */
export const addedBidKey = (buyer: string, sent_on: string) => `${ADDED_BID_PREFIX}${buyer.trim().replace(/\s+/g, " ")} ${sent_on}`;
