CREATE TABLE `department_members` (
	`department_member_id` text PRIMARY KEY NOT NULL,
	`department_id` text NOT NULL,
	`person_id` text NOT NULL,
	`only_for_lob` text,
	`added_by` text NOT NULL,
	`added_at` text NOT NULL,
	`removed_at` text,
	`removed_by` text,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`department_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `department_members_department` ON `department_members` (`department_id`);--> statement-breakpoint
CREATE INDEX `department_members_person` ON `department_members` (`person_id`);--> statement-breakpoint
CREATE TABLE `departments` (
	`department_id` text PRIMARY KEY NOT NULL,
	`key` text,
	`name` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `departments_key` ON `departments` (`key`);--> statement-breakpoint
INSERT INTO `departments` (`department_id`, `key`, `name`, `sort`, `created_at`) VALUES
	('5d1f0a2e-4c6b-4f0e-9a01-000000000001', 'finance', 'Finance', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	('5d1f0a2e-4c6b-4f0e-9a01-000000000002', 'hr', 'HR', 2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	('5d1f0a2e-4c6b-4f0e-9a01-000000000003', 'compliance', 'Compliance and legal', 3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	('5d1f0a2e-4c6b-4f0e-9a01-000000000004', 'it', 'IT', 4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	('5d1f0a2e-4c6b-4f0e-9a01-000000000005', 'other', 'Other', 5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
