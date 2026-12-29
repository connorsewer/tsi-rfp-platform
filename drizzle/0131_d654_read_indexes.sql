DROP INDEX `ai_runs_rfp_idx`;--> statement-breakpoint
CREATE INDEX `ai_runs_rfp_cost_idx` ON `ai_runs` (`rfp_id`,`task_id`,`generated_at`,`cost_usd`);--> statement-breakpoint
CREATE INDEX `proposed_changes_rfp_idx` ON `proposed_changes` (`rfp_id`,`source`,`decision`);--> statement-breakpoint
CREATE INDEX `proposed_changes_waiting_idx` ON `proposed_changes` (`created_by`,`source`,`decision`,`batch_id`);