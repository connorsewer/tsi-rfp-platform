CREATE TABLE `held_matches` (
	`name` text NOT NULL,
	`key` text NOT NULL,
	`stamp` text NOT NULL,
	`raw` text NOT NULL,
	`match` text NOT NULL,
	`put_at` integer NOT NULL,
	PRIMARY KEY(`name`, `key`)
);
--> statement-breakpoint
CREATE INDEX `held_matches_put_idx` ON `held_matches` (`name`,`put_at`);