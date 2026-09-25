CREATE TABLE `accounts` (
	`person_id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`role` text NOT NULL,
	`password_hash` text,
	`password_set_at` text,
	`invite_hash` text,
	`invite_expires_at` text,
	`invited_by` text,
	`created_at` text NOT NULL,
	`turned_off_at` text,
	`last_sign_in_at` text,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_actor_id_unique` ON `accounts` (`actor_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_invite_hash_unique` ON `accounts` (`invite_hash`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`session_hash` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`revoked_at` text,
	FOREIGN KEY (`person_id`) REFERENCES `accounts`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sessions_person_idx` ON `sessions` (`person_id`);