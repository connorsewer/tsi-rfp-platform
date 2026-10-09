ALTER TABLE `accounts` ADD `failed_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `accounts` ADD `failed_since` text;--> statement-breakpoint
ALTER TABLE `accounts` ADD `locked_until` text;