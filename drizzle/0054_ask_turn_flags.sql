CREATE TABLE `ask_turn_flags` (
	`turn_id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`note` text,
	`flagged_at` text NOT NULL,
	`label` text,
	`labeled_by` text,
	`labeled_at` text,
	FOREIGN KEY (`turn_id`) REFERENCES `ask_turns`(`turn_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ask_turn_flags_flagged_idx` ON `ask_turn_flags` (`flagged_at`);