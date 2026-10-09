CREATE TABLE `prompt_texts` (
	`text_hash` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `prompts` (
	`prompt_hash` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`task_version` text NOT NULL,
	`system_hash` text NOT NULL,
	`user` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `prompts_created_idx` ON `prompts` (`created_at`);