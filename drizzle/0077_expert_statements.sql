CREATE TABLE `expert_statement_answers` (
	`answer_id` text PRIMARY KEY NOT NULL,
	`statement_id` text NOT NULL,
	`answer` text NOT NULL,
	`correction` text,
	`person_id` text NOT NULL,
	`review_id` text,
	`answered_at` text NOT NULL,
	FOREIGN KEY (`statement_id`) REFERENCES `expert_statements`(`statement_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `expert_statement_answers_statement_idx` ON `expert_statement_answers` (`statement_id`);--> statement-breakpoint
CREATE TABLE `expert_statements` (
	`statement_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`sme_question_id` text NOT NULL,
	`position` integer NOT NULL,
	`text` text NOT NULL,
	`source` text,
	`set_by` text NOT NULL,
	`ai_run_id` text,
	`edited` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`removed_at` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sme_question_id`) REFERENCES `sme_questions`(`sme_question_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `expert_statements_question_idx` ON `expert_statements` (`sme_question_id`,`position`);