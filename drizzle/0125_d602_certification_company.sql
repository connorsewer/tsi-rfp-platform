PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_fact_certifications` (
	`fact_id` text NOT NULL,
	`company` text DEFAULT 'TSI' NOT NULL,
	`standard` text NOT NULL,
	`status` text NOT NULL,
	`version` text,
	`valid_through` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`fact_id`, `company`)
);
--> statement-breakpoint
INSERT INTO `__new_fact_certifications`("fact_id", "company", "standard", "status", "version", "valid_through", "updated_at") SELECT "fact_id", 'TSI', "standard", "status", "version", "valid_through", "updated_at" FROM `fact_certifications`;--> statement-breakpoint
DROP TABLE `fact_certifications`;--> statement-breakpoint
ALTER TABLE `__new_fact_certifications` RENAME TO `fact_certifications`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `fact_certifications_standard` ON `fact_certifications` (`standard`,`company`);