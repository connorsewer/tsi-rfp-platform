CREATE INDEX `ai_runs_prompt_idx` ON `ai_runs` (`prompt_hash`,`status`,`generated_at`);--> statement-breakpoint
CREATE INDEX `ai_runs_task_idx` ON `ai_runs` (`task_id`,`status`);--> statement-breakpoint
CREATE INDEX `document_chunks_rfp_idx` ON `document_chunks` (`rfp_id`,`package_item_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `jobs_rfp_kind_idx` ON `jobs` (`rfp_id`,`kind`);--> statement-breakpoint
CREATE INDEX `verification_ledger_item_idx` ON `verification_ledger` (`content_item_id`,`at`);--> statement-breakpoint
CREATE INDEX `workflow_events_type_object_idx` ON `workflow_events` (`event_type`,`related_object_id`);--> statement-breakpoint
CREATE INDEX `workflow_events_actor_idx` ON `workflow_events` (`actor_id`,`event_at`);--> statement-breakpoint
CREATE INDEX `workflow_events_intake_idx` ON `workflow_events` (`intake_event_id`,`event_type`);--> statement-breakpoint
CREATE INDEX `workflow_events_correlation_idx` ON `workflow_events` (`correlation_id`);