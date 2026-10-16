CREATE TABLE `feedback_notes` (
	`note_id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`kind` text NOT NULL,
	`body` text NOT NULL,
	`path` text,
	`rfp_id` text,
	`page_title` text,
	`viewport` text,
	`build` text,
	`picture_sha256` text,
	`via` text NOT NULL,
	`status` text DEFAULT 'received' NOT NULL,
	`status_by` text,
	`status_at` text,
	`seen_at` text,
	`sent_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `feedback_notes_actor_idx` ON `feedback_notes` (`actor_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `feedback_notes_status_idx` ON `feedback_notes` (`status`);--> statement-breakpoint
CREATE TABLE `feedback_replies` (
	`reply_id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`written_at` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `feedback_notes`(`note_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `feedback_replies_note_idx` ON `feedback_replies` (`note_id`,`written_at`);