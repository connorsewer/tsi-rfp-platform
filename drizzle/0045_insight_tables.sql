CREATE TABLE `insight_tables` (
	`table_id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`title` text NOT NULL,
	`block` text NOT NULL,
	`from_path` text NOT NULL,
	`list` text NOT NULL,
	`columns` text NOT NULL,
	`sort` text,
	`row_limit` integer,
	`rfp_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `insight_tables_actor_idx` ON `insight_tables` (`actor_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `insight_tables_rfp_idx` ON `insight_tables` (`rfp_id`);