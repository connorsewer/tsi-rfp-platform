CREATE TABLE `deliverables` (
	`deliverable_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`source_package_item_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`removed_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `deliverables_rfp_idx` ON `deliverables` (`rfp_id`);--> statement-breakpoint
CREATE TABLE `outline_items` (
	`item_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`deliverable_id` text NOT NULL,
	`parent_item_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`kind` text NOT NULL,
	`words` text DEFAULT '' NOT NULL,
	`label` text,
	`print_words` integer DEFAULT true NOT NULL,
	`fixed_type` text,
	`requirement_id` text,
	`level` integer,
	`inside` integer,
	`bullet` integer DEFAULT false NOT NULL,
	`joined` integer DEFAULT false NOT NULL,
	`covers` text DEFAULT '[]' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`removed_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deliverable_id`) REFERENCES `deliverables`(`deliverable_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `outline_items_rfp_idx` ON `outline_items` (`rfp_id`,`deliverable_id`);--> statement-breakpoint
CREATE INDEX `outline_items_requirement_idx` ON `outline_items` (`requirement_id`);