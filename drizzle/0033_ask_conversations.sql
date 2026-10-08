CREATE TABLE `ask_conversations` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`scope` text NOT NULL,
	`rfp_id` text,
	`title` text,
	`marked_at` text,
	`pinned_at` text,
	`shared_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ask_conversations_actor_idx` ON `ask_conversations` (`actor_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `ask_parts` (
	`part_id` text PRIMARY KEY NOT NULL,
	`turn_id` text NOT NULL,
	`role` text NOT NULL,
	`step` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`part` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`turn_id`) REFERENCES `ask_turns`(`turn_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ask_parts_turn_ordinal_idx` ON `ask_parts` (`turn_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `ask_turns` (
	`turn_id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`actor_id` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`tier` text NOT NULL,
	`context` text DEFAULT '{}' NOT NULL,
	`steps` integer DEFAULT 0 NOT NULL,
	`replaces_turn_id` text,
	`note` text,
	`started_at` text NOT NULL,
	`heartbeat_at` text,
	`finished_at` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `ask_conversations`(`conversation_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ask_turns_conversation_ordinal_idx` ON `ask_turns` (`conversation_id`,`ordinal`);--> statement-breakpoint
CREATE UNIQUE INDEX `ask_turns_one_running_idx` ON `ask_turns` (`conversation_id`) WHERE "ask_turns"."status" = 'running';--> statement-breakpoint
CREATE INDEX `ask_turns_status_idx` ON `ask_turns` (`status`,`heartbeat_at`);