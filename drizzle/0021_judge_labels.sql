CREATE TABLE `judge_labels` (
	`pair_id` text PRIMARY KEY NOT NULL,
	`claim` text NOT NULL,
	`passage` text NOT NULL,
	`source` text NOT NULL,
	`shown` text,
	`label` text,
	`note` text,
	`labeled_by` text,
	`labeled_at` text,
	`sampled_at` text NOT NULL
);
