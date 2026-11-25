PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_fact_stewardship` (
	`fact_id` text PRIMARY KEY NOT NULL,
	`owner_id` text,
	`backup_id` text,
	`writer_id` text,
	`review_every_days` integer DEFAULT 365,
	`confirmed_at` text,
	`confirmed_by` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`backup_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`writer_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_fact_stewardship`("fact_id", "owner_id", "backup_id", "writer_id", "review_every_days", "confirmed_at", "confirmed_by", "updated_at") SELECT "fact_id", "owner_id", "backup_id", "writer_id", "review_every_days", "confirmed_at", "confirmed_by", "updated_at" FROM `fact_stewardship`;--> statement-breakpoint
DROP TABLE `fact_stewardship`;--> statement-breakpoint
ALTER TABLE `__new_fact_stewardship` RENAME TO `fact_stewardship`;--> statement-breakpoint
PRAGMA foreign_keys=ON;