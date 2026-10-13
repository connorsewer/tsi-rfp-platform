CREATE TABLE `requirement_reads` (
	`requirement_read_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`package_item_id` text NOT NULL,
	`correlation_id` text NOT NULL,
	`passage_count` integer NOT NULL,
	`accounted` integer NOT NULL,
	`unaccounted_ids` text DEFAULT '[]' NOT NULL,
	`furniture_ids` text DEFAULT '[]' NOT NULL,
	`by_kind` text DEFAULT '{}' NOT NULL,
	`disagreements` integer DEFAULT 0 NOT NULL,
	`refused` integer DEFAULT 0 NOT NULL,
	`message` text,
	`complete` integer NOT NULL,
	`read_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`package_item_id`) REFERENCES `package_items`(`package_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `requirement_reads_rfp_idx` ON `requirement_reads` (`rfp_id`,`package_item_id`);--> statement-breakpoint
ALTER TABLE `requirements` ADD `passage_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `requirements` ADD `second_read_kind` text;