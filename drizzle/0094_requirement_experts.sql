ALTER TABLE `requirements` ADD `expert_person_id` text REFERENCES people(person_id);--> statement-breakpoint
ALTER TABLE `requirements` ADD `expert_department_id` text REFERENCES departments(department_id);--> statement-breakpoint
ALTER TABLE `requirements` ADD `expert_set_by` text;--> statement-breakpoint
ALTER TABLE `requirements` ADD `expert_set_at` text;--> statement-breakpoint
-- D-509: an instruction's person ("who confirms we can comply") is its expert. Each is copied into the expert column, with
-- the time of its last assignment, and the writer column then means a question's own writer only. A person who assigned
-- themselves is stored by their sign-in name (actor id), so that is mapped to their person through accounts. Rows that
-- already have an expert choice are skipped, so running this again moves nothing twice. An owner who is neither on
-- People nor a sign-in name is left as it is.
UPDATE `requirements` SET
  `expert_person_id` = coalesce(
    (SELECT p.`person_id` FROM `people` p WHERE p.`person_id` = `requirements`.`proposed_domain_owner_id`),
    (SELECT a.`person_id` FROM `accounts` a WHERE a.`actor_id` = `requirements`.`proposed_domain_owner_id`)
  ),
  `expert_set_by` = 'signet:0094',
  `expert_set_at` = coalesce(
    (SELECT max(e.`event_at`) FROM `workflow_events` e WHERE e.`event_type` = 'requirement.owner_assigned' AND e.`related_object_id` = `requirements`.`requirement_id`),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  )
WHERE `kind` <> 'question'
  AND `proposed_domain_owner_id` IS NOT NULL
  AND `expert_set_by` IS NULL
  AND (
    `proposed_domain_owner_id` IN (SELECT `person_id` FROM `people`)
    OR `proposed_domain_owner_id` IN (SELECT `actor_id` FROM `accounts`)
  );--> statement-breakpoint
UPDATE `requirements` SET `proposed_domain_owner_id` = NULL
WHERE `kind` <> 'question' AND `expert_set_by` = 'signet:0094' AND `expert_person_id` IS NOT NULL AND `proposed_domain_owner_id` IS NOT NULL;
