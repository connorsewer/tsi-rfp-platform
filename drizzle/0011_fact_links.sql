CREATE TABLE `fact_links` (
	`content_item_id` text NOT NULL,
	`fact_id` text NOT NULL,
	`mention` text NOT NULL,
	`claim_text` text NOT NULL,
	`verdict` text NOT NULL,
	`content_hash` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`content_item_id`, `fact_id`, `mention`)
);
--> statement-breakpoint
CREATE INDEX `fact_links_fact_idx` ON `fact_links` (`fact_id`);