CREATE TABLE `agent_keys` (
	`key_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`key_hash` text NOT NULL,
	`key_hint` text NOT NULL,
	`on_behalf_of` text NOT NULL,
	`lanes` text NOT NULL,
	`daily_cap_usd` real NOT NULL,
	`expires_at` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`revoked_at` text,
	`revoked_by` text,
	`last_used_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_keys_name_unique` ON `agent_keys` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_keys_key_hash_unique` ON `agent_keys` (`key_hash`);--> statement-breakpoint
CREATE TABLE `agent_requests` (
	`request_id` text PRIMARY KEY NOT NULL,
	`agent_name` text NOT NULL,
	`on_behalf_of` text NOT NULL,
	`kind` text NOT NULL,
	`rfp_id` text,
	`object_ids` text DEFAULT '[]' NOT NULL,
	`summary` text NOT NULL,
	`rationale` text,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` text NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`decision_note` text
);
--> statement-breakpoint
CREATE INDEX `agent_requests_status_idx` ON `agent_requests` (`status`,`created_at`);