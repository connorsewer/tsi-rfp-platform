CREATE TABLE `expert_desks` (
	`desk_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`rfp_id` text NOT NULL,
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
CREATE UNIQUE INDEX `expert_desks_token_hash_unique` ON `expert_desks` (`token_hash`);--> statement-breakpoint
CREATE INDEX `expert_desks_rfp_person_idx` ON `expert_desks` (`rfp_id`,`person_id`);