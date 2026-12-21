DROP INDEX `answer_comments_thread_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `answer_comments_thread_idx` ON `answer_comments` (`thread_id`,`ordinal`);--> statement-breakpoint
DROP INDEX `exhibit_versions_exhibit_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `exhibit_versions_exhibit_idx` ON `exhibit_versions` (`exhibit_id`,`n`);