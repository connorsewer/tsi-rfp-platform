CREATE TABLE `word_pictures` (
	`picture_id` text PRIMARY KEY NOT NULL,
	`document_import_id` text NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`kind` text NOT NULL,
	`exhibit_id` text,
	`base_version` integer NOT NULL,
	`after` integer,
	`media` text,
	`name` text,
	`sha256` text,
	`decision` text DEFAULT 'pending' NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`result` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `word_pictures_import_idx` ON `word_pictures` (`document_import_id`);--> statement-breakpoint
CREATE INDEX `word_pictures_requirement_idx` ON `word_pictures` (`requirement_id`);