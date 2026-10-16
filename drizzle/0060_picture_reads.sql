CREATE TABLE `picture_reads` (
	`sha256` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`description` text,
	`words` text,
	`ai_run_id` text,
	`message` text,
	`read_at` text NOT NULL
);
