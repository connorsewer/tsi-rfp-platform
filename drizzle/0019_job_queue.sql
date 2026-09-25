ALTER TABLE `jobs` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `run_after` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `heartbeat_at` text;