CREATE TABLE `department_asks` (
	`department_ask_id` text PRIMARY KEY NOT NULL,
	`send_id` text NOT NULL,
	`department_id` text NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`sent_by` text NOT NULL,
	`sent_at` text NOT NULL,
	`due_at` text,
	`moved_to` text,
	`closed_by` text,
	`closed_at` text,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`department_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `department_asks_department` ON `department_asks` (`department_id`);--> statement-breakpoint
CREATE INDEX `department_asks_rfp` ON `department_asks` (`rfp_id`);--> statement-breakpoint
CREATE INDEX `department_asks_send` ON `department_asks` (`send_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `department_asks_one_open` ON `department_asks` (`requirement_id`,`department_id`) WHERE "department_asks"."state" = 'open';