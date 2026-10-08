CREATE TABLE `action_calls` (
	`idempotency_key` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`actor_id` text NOT NULL,
	`correlation_id` text NOT NULL,
	`result` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `proposed_changes` ADD `action` text;--> statement-breakpoint
ALTER TABLE `proposed_changes` ADD `action_input` text;--> statement-breakpoint
ALTER TABLE `proposed_changes` ADD `preview` text;--> statement-breakpoint
ALTER TABLE `proposed_changes` ADD `versions_read` text;--> statement-breakpoint
ALTER TABLE `proposed_changes` ADD `seal` text;