CREATE TABLE `ask_notes` (
	`note_id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`owner_id` text,
	`text` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`edited_by` text,
	`edited_at` text,
	`removed_by` text,
	`removed_at` text
);
--> statement-breakpoint
CREATE INDEX `ask_notes_scope_idx` ON `ask_notes` (`scope`,`owner_id`);