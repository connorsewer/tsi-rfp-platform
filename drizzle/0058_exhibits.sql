CREATE TABLE `exhibit_ties` (
	`tie_id` text PRIMARY KEY NOT NULL,
	`exhibit_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`rfp_id` text NOT NULL,
	`tied_by` text NOT NULL,
	`tied_at` text NOT NULL,
	`untied_by` text,
	`untied_at` text
);
--> statement-breakpoint
CREATE INDEX `exhibit_ties_requirement_idx` ON `exhibit_ties` (`requirement_id`);--> statement-breakpoint
CREATE INDEX `exhibit_ties_exhibit_idx` ON `exhibit_ties` (`exhibit_id`);--> statement-breakpoint
CREATE TABLE `exhibit_versions` (
	`version_id` text PRIMARY KEY NOT NULL,
	`exhibit_id` text NOT NULL,
	`n` integer NOT NULL,
	`name` text NOT NULL,
	`ext` text NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`stored_path` text NOT NULL,
	`how` text NOT NULL,
	`added_by` text NOT NULL,
	`added_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `exhibit_versions_exhibit_idx` ON `exhibit_versions` (`exhibit_id`,`n`);--> statement-breakpoint
CREATE TABLE `rfp_exhibits` (
	`exhibit_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`version_id` text NOT NULL,
	`from_content_item_id` text,
	`added_by` text NOT NULL,
	`added_at` text NOT NULL,
	`taken_off_by` text,
	`taken_off_at` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `rfp_exhibits_rfp_idx` ON `rfp_exhibits` (`rfp_id`);--> statement-breakpoint
ALTER TABLE `required_artifacts` ADD `exhibit_id` text;