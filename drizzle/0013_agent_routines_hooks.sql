CREATE TABLE `agent_deliveries` (
	`delivery_id` text PRIMARY KEY NOT NULL,
	`hook_id` text NOT NULL,
	`key_id` text NOT NULL,
	`routine_id` text,
	`playbook` text,
	`dedupe_key` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`last_status` text,
	`created_at` text NOT NULL,
	`sent_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_deliveries_dedupe_key_unique` ON `agent_deliveries` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `agent_deliveries_due_idx` ON `agent_deliveries` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `agent_hooks` (
	`hook_id` text PRIMARY KEY NOT NULL,
	`key_id` text NOT NULL,
	`url` text NOT NULL,
	`format` text NOT NULL,
	`secret` text NOT NULL,
	`token` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`disabled_at` text,
	`disabled_reason` text,
	`last_delivery_at` text,
	`last_status` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_hooks_key_id_unique` ON `agent_hooks` (`key_id`);--> statement-breakpoint
CREATE TABLE `agent_routines` (
	`routine_id` text PRIMARY KEY NOT NULL,
	`key_id` text NOT NULL,
	`playbook` text NOT NULL,
	`wake_on` text NOT NULL,
	`at_time` text,
	`days` text,
	`next_fire_at` text,
	`cursor_sequence` integer,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`last_fired_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_routines_key_playbook_idx` ON `agent_routines` (`key_id`,`playbook`);