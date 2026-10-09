CREATE TABLE `declared_change` (
	`reason` text PRIMARY KEY NOT NULL,
	`set_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workflow_events` ADD `prev_hash` text;--> statement-breakpoint
ALTER TABLE `workflow_events` ADD `hash` text;
--> statement-breakpoint
CREATE TRIGGER `workflow_events_no_update` BEFORE UPDATE ON `workflow_events`
WHEN NOT EXISTS (SELECT 1 FROM `declared_change`) AND NOT (OLD.`hash` IS NULL AND NEW.`sequence` IS OLD.`sequence` AND NEW.`event_id` IS OLD.`event_id` AND NEW.`correlation_id` IS OLD.`correlation_id` AND NEW.`rfp_id` IS OLD.`rfp_id` AND NEW.`intake_event_id` IS OLD.`intake_event_id` AND NEW.`event_type` IS OLD.`event_type` AND NEW.`previous_state` IS OLD.`previous_state` AND NEW.`new_state` IS OLD.`new_state` AND NEW.`actor_type` IS OLD.`actor_type` AND NEW.`actor_id` IS OLD.`actor_id` AND NEW.`event_at` IS OLD.`event_at` AND NEW.`reason` IS OLD.`reason` AND NEW.`related_object_type` IS OLD.`related_object_type` AND NEW.`related_object_id` IS OLD.`related_object_id` AND NEW.`metadata` IS OLD.`metadata`)
BEGIN
	SELECT RAISE(ABORT, 'workflow_events is append-only outside a declared change (G-10a)');
END;--> statement-breakpoint
CREATE TRIGGER `workflow_events_no_delete` BEFORE DELETE ON `workflow_events`
WHEN NOT EXISTS (SELECT 1 FROM `declared_change`)
BEGIN
	SELECT RAISE(ABORT, 'workflow_events is append-only outside a declared change (G-10a)');
END;
