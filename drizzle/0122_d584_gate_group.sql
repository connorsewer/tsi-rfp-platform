ALTER TABLE `requirement_gates` ADD `department_id` text REFERENCES departments(department_id);--> statement-breakpoint
ALTER TABLE `requirement_gates` ADD `department_set_by` text;--> statement-breakpoint
ALTER TABLE `requirement_gates` ADD `department_set_at` text;