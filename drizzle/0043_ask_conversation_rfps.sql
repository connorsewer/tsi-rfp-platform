CREATE TABLE `ask_conversation_rfps` (
	`conversation_id` text NOT NULL,
	`rfp_id` text NOT NULL,
	`first_at` text NOT NULL,
	PRIMARY KEY(`conversation_id`, `rfp_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `ask_conversations`(`conversation_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ask_conversation_rfps_rfp_idx` ON `ask_conversation_rfps` (`rfp_id`);