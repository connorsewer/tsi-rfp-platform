CREATE TABLE `document_passages` (
	`passage_id` text PRIMARY KEY NOT NULL,
	`package_item_id` text NOT NULL,
	`rfp_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`shape` text NOT NULL,
	`text` text NOT NULL,
	`label` text,
	`body_start` integer DEFAULT 0 NOT NULL,
	`page` integer,
	`page_end` integer,
	`locator` text NOT NULL,
	`anchor` text NOT NULL,
	`style` text NOT NULL,
	`char_count` integer NOT NULL,
	FOREIGN KEY (`package_item_id`) REFERENCES `package_items`(`package_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `document_passages_item_idx` ON `document_passages` (`package_item_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `document_passages_rfp_idx` ON `document_passages` (`rfp_id`);--> statement-breakpoint
CREATE TABLE `document_reads` (
	`package_item_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`status` text NOT NULL,
	`reader` text,
	`message` text,
	`source_chars` integer DEFAULT 0 NOT NULL,
	`passage_chars` integer DEFAULT 0 NOT NULL,
	`passage_count` integer DEFAULT 0 NOT NULL,
	`page_count` integer,
	`pages_read` integer,
	`pages_without_text` integer DEFAULT 0 NOT NULL,
	`capped` integer DEFAULT false NOT NULL,
	`read_at` text NOT NULL,
	FOREIGN KEY (`package_item_id`) REFERENCES `package_items`(`package_item_id`) ON UPDATE no action ON DELETE no action
);
