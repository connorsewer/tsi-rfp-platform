CREATE TABLE `zoho_rfp_records` (
	`zoho_record_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`zoho_number` text,
	`status` text,
	`disposition` text,
	`reason_for_pass` text,
	`submission_date` text,
	`tcv_usd` real,
	`analyst` text,
	`proposal_lead` text,
	`row` text DEFAULT '{}' NOT NULL,
	`zoho_modified_at` text,
	`imported_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `zoho_rfp_records_rfp_idx` ON `zoho_rfp_records` (`rfp_id`);