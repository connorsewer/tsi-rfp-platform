CREATE TABLE `answer_comments` (
	`comment_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`ordinal` integer DEFAULT 0 NOT NULL,
	`anchor_version` integer,
	`anchor_quote` text DEFAULT '' NOT NULL,
	`anchor_start` integer,
	`body` text NOT NULL,
	`history` text DEFAULT '[]' NOT NULL,
	`author_id` text,
	`author_name` text NOT NULL,
	`via` text DEFAULT 'app' NOT NULL,
	`for_person_id` text,
	`created_at` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`resolved_by` text,
	`resolved_at` text,
	`resolved_note` text,
	`withdrawn_at` text,
	`document_import_id` text,
	`word_key` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `answer_comments_rfp_idx` ON `answer_comments` (`rfp_id`,`requirement_id`);--> statement-breakpoint
CREATE INDEX `answer_comments_thread_idx` ON `answer_comments` (`thread_id`,`ordinal`);