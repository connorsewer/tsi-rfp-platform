CREATE TABLE `requirement_confirmations` (
	`requirement_confirmation_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`package_item_id` text NOT NULL,
	`requirement_read_id` text NOT NULL,
	`confirmed_by` text NOT NULL,
	`confirmed_at` text NOT NULL,
	`rows` integer NOT NULL,
	`questions` integer NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`package_item_id`) REFERENCES `package_items`(`package_item_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_read_id`) REFERENCES `requirement_reads`(`requirement_read_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `requirement_confirmations_rfp_idx` ON `requirement_confirmations` (`rfp_id`,`package_item_id`);
--> statement-breakpoint
CREATE TABLE `draft_gate_exempt` (
	`rfp_id` text PRIMARY KEY NOT NULL,
	`lifecycle_state` text NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `draft_gate_exempt` (`rfp_id`, `lifecycle_state`, `recorded_at`) SELECT `rfp_id`, `lifecycle_state`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM `rfp_opportunities` WHERE `lifecycle_state` IN ('drafting', 'owner_review', 'domain_review', 'final_qa', 'submission_ready', 'submitted', 'awaiting_outcome', 'won_closed', 'lost_closed', 'cancelled_closed', 'withdrawn_closed');