CREATE TABLE `content_item_versions` (
	`content_item_version_id` text PRIMARY KEY NOT NULL,
	`content_item_id` text NOT NULL,
	`version` integer NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`content_hash` text NOT NULL,
	`actor_id` text NOT NULL,
	`via` text NOT NULL,
	`note` text,
	`related_object_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`content_item_id`) REFERENCES `content_items`(`content_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_item_versions_item_version_idx` ON `content_item_versions` (`content_item_id`,`version`);--> statement-breakpoint
CREATE INDEX `content_item_versions_hash_idx` ON `content_item_versions` (`content_hash`);--> statement-breakpoint
CREATE TABLE `document_import_changes` (
	`document_import_change_id` text PRIMARY KEY NOT NULL,
	`document_import_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`base_version` integer NOT NULL,
	`base_text` text NOT NULL,
	`current_version` integer NOT NULL,
	`uploaded_text` text NOT NULL,
	`authors` text DEFAULT '[]' NOT NULL,
	`decision` text DEFAULT 'pending' NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`result_version` integer,
	`note` text,
	FOREIGN KEY (`document_import_id`) REFERENCES `document_imports`(`document_import_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `document_import_changes_import_idx` ON `document_import_changes` (`document_import_id`);--> statement-breakpoint
CREATE TABLE `document_imports` (
	`document_import_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text,
	`file_name` text NOT NULL,
	`file_path` text NOT NULL,
	`checksum` text NOT NULL,
	`uploaded_by` text NOT NULL,
	`uploaded_at` text NOT NULL,
	`summary` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `document_imports_rfp_idx` ON `document_imports` (`rfp_id`,`uploaded_at`);