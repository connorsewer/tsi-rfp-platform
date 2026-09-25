CREATE TABLE `fact_stewardship` (
	`fact_id` text PRIMARY KEY NOT NULL,
	`owner_id` text,
	`backup_id` text,
	`review_every_days` integer DEFAULT 365 NOT NULL,
	`confirmed_at` text,
	`confirmed_by` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`backup_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
