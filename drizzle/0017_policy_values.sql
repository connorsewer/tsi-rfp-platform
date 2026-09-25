CREATE TABLE `policy_values` (
	`path` text PRIMARY KEY NOT NULL,
	`value_json` text,
	`approved_by` text NOT NULL,
	`approved_at` text NOT NULL,
	`note` text
);
