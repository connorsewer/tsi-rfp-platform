CREATE TABLE `content_embeddings` (
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`content_item_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`model` text NOT NULL,
	`dimensions` integer NOT NULL,
	`vector` blob NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_type`, `owner_id`, `model`)
);
--> statement-breakpoint
CREATE INDEX `content_embeddings_item_idx` ON `content_embeddings` (`content_item_id`);