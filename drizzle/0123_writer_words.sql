CREATE TABLE `writer_words` (
	`writer_word_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`words` text NOT NULL,
	`via` text NOT NULL,
	`proposed_change_id` text,
	`created_at` text NOT NULL,
	`taken_back_at` text,
	`taken_back_by` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `writer_words_question_idx` ON `writer_words` (`rfp_id`,`requirement_id`);