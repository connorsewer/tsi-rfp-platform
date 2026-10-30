CREATE TABLE `expert_file_reads` (
	`expert_file_read_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`sme_person_id` text,
	`file_name` text NOT NULL,
	`file_path` text NOT NULL,
	`checksum` text NOT NULL,
	`mime_type` text,
	`uploaded_via` text NOT NULL,
	`uploaded_by` text NOT NULL,
	`uploaded_at` text NOT NULL,
	`status` text DEFAULT 'reading' NOT NULL,
	`failure` text,
	`results` text,
	`ai_run_id` text,
	`sent_at` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sme_person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `expert_file_reads_rfp_idx` ON `expert_file_reads` (`rfp_id`,`uploaded_at`);