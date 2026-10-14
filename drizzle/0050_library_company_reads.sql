CREATE TABLE `library_company_reads` (
	`content_item_id` text PRIMARY KEY NOT NULL,
	`content_hash` text NOT NULL,
	`neutral` integer NOT NULL,
	`basis` text NOT NULL,
	`probability` real,
	`ai_run_id` text,
	`read_at` text NOT NULL,
	FOREIGN KEY (`content_item_id`) REFERENCES `content_items`(`content_item_id`) ON UPDATE no action ON DELETE no action
);
