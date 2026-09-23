CREATE TABLE `answer_outcome_marks` (
	`mark_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`response_item_id` text NOT NULL,
	`mark` text NOT NULL,
	`note` text,
	`marked_by` text NOT NULL,
	`marked_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`response_item_id`) REFERENCES `response_items`(`response_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `answer_outcome_marks_rfp_idx` ON `answer_outcome_marks` (`rfp_id`,`requirement_id`);--> statement-breakpoint
CREATE TABLE `debriefs` (
	`debrief_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`outcome_record_id` text,
	`what_worked` text,
	`what_to_change` text,
	`awarded_to` text,
	`recorded_by` text NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`outcome_record_id`) REFERENCES `outcome_records`(`outcome_record_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `debriefs_rfp_idx` ON `debriefs` (`rfp_id`);