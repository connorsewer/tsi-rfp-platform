CREATE TABLE `buyer_questions` (
	`buyer_question_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text,
	`question_text` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`asked_by` text NOT NULL,
	`created_at` text NOT NULL,
	`sent_by` text,
	`sent_at` text,
	`answer_text` text,
	`answer_package_item_id` text,
	`answered_by` text,
	`answered_at` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `buyer_questions_rfp_idx` ON `buyer_questions` (`rfp_id`);--> statement-breakpoint
CREATE INDEX `buyer_questions_req_idx` ON `buyer_questions` (`requirement_id`);