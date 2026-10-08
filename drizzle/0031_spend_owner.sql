ALTER TABLE `ai_runs` ADD `spend_owner` text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_runs` ADD `via` text;--> statement-breakpoint
CREATE INDEX `ai_runs_owner_idx` ON `ai_runs` (`spend_owner`,`generated_at`);