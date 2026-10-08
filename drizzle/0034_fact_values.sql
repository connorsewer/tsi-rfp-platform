CREATE TABLE `fact_requests` (
	`request_id` text PRIMARY KEY NOT NULL,
	`fact_id` text NOT NULL,
	`value_text` text NOT NULL,
	`reason` text,
	`rfp_id` text,
	`proposed_change_id` text,
	`requested_by` text NOT NULL,
	`requested_at` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`decided_by` text,
	`decided_at` text
);
--> statement-breakpoint
CREATE INDEX `fact_requests_open_idx` ON `fact_requests` (`status`,`fact_id`);--> statement-breakpoint
CREATE TABLE `fact_values` (
	`fact_id` text NOT NULL,
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`value_text` text NOT NULL,
	`value_number` real,
	`reason` text,
	`set_by` text NOT NULL,
	`set_at` text NOT NULL,
	PRIMARY KEY(`fact_id`, `scope`, `scope_id`)
);
