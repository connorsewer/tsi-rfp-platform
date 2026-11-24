CREATE INDEX `jobs_finished_idx` ON `jobs` (`finished_at`);--> statement-breakpoint
CREATE INDEX `requirement_gates_requirement_idx` ON `requirement_gates` (`requirement_id`);--> statement-breakpoint
CREATE INDEX `sme_questions_requirement_idx` ON `sme_questions` (`requirement_id`);