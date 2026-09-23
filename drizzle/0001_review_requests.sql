CREATE TABLE `review_requests` (
	`review_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`rfp_id` text,
	`version` integer,
	`retrieval_snapshot_id` text,
	`sme_question_id` text,
	`requested_action` text,
	`reviewer_person_id` text NOT NULL,
	`requested_by` text NOT NULL,
	`due_at` text,
	`expires_at` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` text NOT NULL,
	`completed_at` text,
	`action` text,
	`reason` text,
	`conditions` text,
	`edited_text` text,
	`requested_domain` text,
	`result_response_item_id` text,
	`revoked_by` text,
	`revoked_at` text,
	FOREIGN KEY (`reviewer_person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_requests_token_hash_unique` ON `review_requests` (`token_hash`);--> statement-breakpoint
CREATE INDEX `review_requests_target_idx` ON `review_requests` (`target_type`,`target_id`);--> statement-breakpoint
CREATE INDEX `review_requests_rfp_idx` ON `review_requests` (`rfp_id`);