CREATE TABLE `shipped_answers` (
	`shipped_answer_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text,
	`bid_key` text NOT NULL,
	`buyer` text NOT NULL,
	`entity` text,
	`line_of_business` text,
	`shipped_on` text NOT NULL,
	`kind` text NOT NULL,
	`question` text NOT NULL,
	`section` text DEFAULT '' NOT NULL,
	`answer_text` text NOT NULL,
	`piece_hash` text NOT NULL,
	`source_file` text NOT NULL,
	`ordinal` integer NOT NULL,
	`content_item_id` text,
	`match` text,
	`match_score` real,
	`imported_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`content_item_id`) REFERENCES `content_items`(`content_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shipped_answers_piece_idx` ON `shipped_answers` (`bid_key`,`kind`,`piece_hash`);--> statement-breakpoint
CREATE INDEX `shipped_answers_item_idx` ON `shipped_answers` (`content_item_id`);--> statement-breakpoint
CREATE INDEX `shipped_answers_rfp_idx` ON `shipped_answers` (`rfp_id`);