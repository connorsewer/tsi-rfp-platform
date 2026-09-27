CREATE TABLE `jev_cases` (
	`case_id` text PRIMARY KEY NOT NULL,
	`line` text NOT NULL,
	`feature` text NOT NULL,
	`question` text NOT NULL,
	`state` text NOT NULL,
	`probability` real NOT NULL,
	`jev_model` text,
	`rfp_id` text,
	`label` text,
	`labeled_by` text,
	`labeled_at` text,
	`sampled_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jev_cases_line_idx` ON `jev_cases` (`line`,`label`);