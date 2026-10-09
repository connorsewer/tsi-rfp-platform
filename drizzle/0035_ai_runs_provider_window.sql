DROP INDEX `ai_runs_provider_idx`;--> statement-breakpoint
CREATE INDEX `ai_runs_provider_idx` ON `ai_runs` (`provider`,`generated_at`);