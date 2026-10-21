CREATE TABLE IF NOT EXISTS `library_views` (
	`view_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`filters` text NOT NULL,
	`assignee_id` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`archived_at` text,
	`archived_by` text,
	FOREIGN KEY (`assignee_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `library_views_assignee_idx` ON `library_views` (`assignee_id`,`archived_at`);