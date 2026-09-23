/** Client-safe (no db, no node:fs): the Import emails form reads these. */

/** The intake channels an imported email can land under. Values from INTAKE_SOURCE_CHANNEL. */
export const MAILBOX_CHANNELS = ["shared_mailbox", "aggregator_email"] as const;
export type MailboxChannel = (typeof MAILBOX_CHANNELS)[number];

export const MAILBOX_CHANNEL_LABELS: Record<MailboxChannel, string> = {
  shared_mailbox: "Shared RFP mailbox",
  aggregator_email: "Bid aggregator email",
};
