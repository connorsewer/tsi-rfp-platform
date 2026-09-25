CREATE TABLE `onboarding` (
	`actor_id` text PRIMARY KEY NOT NULL,
	`welcomed_at` text,
	`tour_at` text,
	`chapters_done` text DEFAULT '[]' NOT NULL,
	`hints_seen` text DEFAULT '[]' NOT NULL,
	`checklist_hidden_at` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `practice_rfps` (
	`rfp_id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	`retired_at` text
);
--> statement-breakpoint
CREATE INDEX `practice_rfps_actor_idx` ON `practice_rfps` (`actor_id`);