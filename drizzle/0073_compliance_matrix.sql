CREATE TABLE IF NOT EXISTS `matrix_notes` (
	`note_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`note_text` text NOT NULL,
	`status` text DEFAULT 'drafted' NOT NULL,
	`source_content_item_ids` text DEFAULT '[]' NOT NULL,
	`claims` text DEFAULT '[]' NOT NULL,
	`ai_run_id` text,
	`edited_by` text,
	`edited_at` text,
	`approved_by` text,
	`approved_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `matrix_notes_req_version_idx` ON `matrix_notes` (`requirement_id`,`version`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matrix_notes_rfp_idx` ON `matrix_notes` (`rfp_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `requirement_links` (
	`link_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`answered_by_requirement_id` text NOT NULL,
	`confirmed_by` text NOT NULL,
	`confirmed_at` text NOT NULL,
	`removed_by` text,
	`removed_at` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`answered_by_requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `requirement_links_rfp_idx` ON `requirement_links` (`rfp_id`,`requirement_id`);--> statement-breakpoint
ALTER TABLE `requirements` ADD `matrix_print` integer;--> statement-breakpoint
ALTER TABLE `requirements` ADD `matrix_comply` text;--> statement-breakpoint
ALTER TABLE `rfp_opportunities` ADD `matrix_on` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `rfp_opportunities` ADD `matrix_after_requirement_id` text;--> statement-breakpoint
ALTER TABLE `rfp_opportunities` ADD `matrix_by` text;--> statement-breakpoint
ALTER TABLE `rfp_opportunities` ADD `matrix_at` text;