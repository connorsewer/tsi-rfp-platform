CREATE TABLE IF NOT EXISTS `expert_documents` (
	`expert_document_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`person_id` text NOT NULL,
	`package_item_id` text,
	`heading_requirement_id` text,
	`title` text NOT NULL,
	`mode` text NOT NULL,
	`ask_kind` text DEFAULT 'answer_and_confirm' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`finished_at` text,
	`finished_note` text,
	`closed_at` text,
	`closed_by` text,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `expert_documents_rfp_person_idx` ON `expert_documents` (`rfp_id`,`person_id`);--> statement-breakpoint
ALTER TABLE `sme_questions` ADD `expert_document_id` text;