CREATE TABLE `fact_certifications` (
	`fact_id` text PRIMARY KEY NOT NULL,
	`standard` text NOT NULL,
	`status` text NOT NULL,
	`version` text,
	`valid_through` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fact_certifications_standard` ON `fact_certifications` (`standard`);