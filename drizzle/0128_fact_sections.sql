CREATE TABLE `fact_section_facts` (
	`fact_id` text PRIMARY KEY NOT NULL,
	`section_id` text NOT NULL,
	`placed_at` text NOT NULL,
	FOREIGN KEY (`section_id`) REFERENCES `fact_sections`(`section_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `fact_sections` (
	`section_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fact_sections_name` ON `fact_sections` ("name" COLLATE NOCASE);