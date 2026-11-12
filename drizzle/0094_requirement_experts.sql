ALTER TABLE `requirements` ADD `expert_person_id` text REFERENCES people(person_id);--> statement-breakpoint
ALTER TABLE `requirements` ADD `expert_department_id` text REFERENCES departments(department_id);--> statement-breakpoint
ALTER TABLE `requirements` ADD `expert_set_by` text;--> statement-breakpoint
ALTER TABLE `requirements` ADD `expert_set_at` text;--> statement-breakpoint
-- D-509: an instruction's person ("who confirms we can comply") is its expert. Each is copied into the expert column, with
-- the time of its last assignment, and the writer column then means a question's own writer only. Rows that already
-- have an expert choice are skipped, so running this again moves nothing twice.
UPDATE `requirements` SET
  `expert_person_id` = `proposed_domain_owner_id`,
  `expert_set_by` = 'signet:0094',
  `expert_set_at` = coalesce(
    (SELECT max(e.`event_at`) FROM `workflow_events` e WHERE e.`event_type` = 'requirement.owner_assigned' AND e.`related_object_id` = `requirements`.`requirement_id`),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  )
WHERE `kind` <> 'question'
  AND `proposed_domain_owner_id` IS NOT NULL
  AND `expert_set_by` IS NULL
  AND `proposed_domain_owner_id` IN (SELECT `person_id` FROM `people`);--> statement-breakpoint
UPDATE `requirements` SET `proposed_domain_owner_id` = NULL
WHERE `kind` <> 'question' AND `expert_set_by` = 'signet:0094' AND `proposed_domain_owner_id` = `expert_person_id`;
