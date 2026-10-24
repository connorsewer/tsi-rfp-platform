CREATE TABLE IF NOT EXISTS `expert_pages` (
	`page_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`person_id` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`revoked_by` text,
	`revoked_at` text,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `expert_pages_token_hash_unique` ON `expert_pages` (`token_hash`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `expert_pages_person_idx` ON `expert_pages` (`person_id`,`status`);