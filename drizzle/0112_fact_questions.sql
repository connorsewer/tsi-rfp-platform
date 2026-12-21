ALTER TABLE `fact_requests` ADD `origin` text;--> statement-breakpoint
ALTER TABLE `fact_requests` ADD `label` text;--> statement-breakpoint
ALTER TABLE `fact_requests` ADD `department_id` text REFERENCES departments(department_id);--> statement-breakpoint
CREATE INDEX `fact_requests_origin_idx` ON `fact_requests` (`origin`,`status`);