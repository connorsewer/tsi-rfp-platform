CREATE TABLE `proposed_changes` (
	`proposed_change_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text,
	`source` text NOT NULL,
	`batch_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`base_version` integer NOT NULL,
	`base_text` text NOT NULL,
	`current_version` integer NOT NULL,
	`proposed_text` text NOT NULL,
	`edited_text` text,
	`reason` text,
	`authors` text DEFAULT '[]' NOT NULL,
	`decision` text DEFAULT 'pending' NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`result_version` integer,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `proposed_changes_batch_idx` ON `proposed_changes` (`batch_id`);--> statement-breakpoint
CREATE INDEX `proposed_changes_target_idx` ON `proposed_changes` (`target_id`,`decision`);--> statement-breakpoint
ALTER TABLE `rfp_opportunities` ADD `drafting_notes` text;--> statement-breakpoint
INSERT INTO `proposed_changes` (`proposed_change_id`, `rfp_id`, `source`, `batch_id`, `target_type`, `target_id`, `base_version`, `base_text`, `current_version`, `proposed_text`, `authors`, `decision`, `decided_by`, `decided_at`, `result_version`, `note`, `created_by`, `created_at`)
SELECT c.`document_import_change_id`, i.`rfp_id`, 'word', c.`document_import_id`, c.`target_type`, c.`target_id`, c.`base_version`, c.`base_text`, c.`current_version`, c.`uploaded_text`, c.`authors`, c.`decision`, c.`decided_by`, c.`decided_at`, c.`result_version`, c.`note`, i.`uploaded_by`, i.`uploaded_at`
FROM `document_import_changes` c JOIN `document_imports` i ON i.`document_import_id` = c.`document_import_id` ORDER BY c.rowid;
