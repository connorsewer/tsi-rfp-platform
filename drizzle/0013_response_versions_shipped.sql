ALTER TABLE `submission_receipts` ADD `shipped_response_item_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
-- Adversarial H8: before the unique index, give any second row with the same (requirement_id, version)
-- the next free version for its requirement, oldest first (created_at, then rowid). The first row keeps
-- its number; each moved row notes the move in its change_history. On data with no duplicates this
-- changes nothing. scripts/fix-response-versions.ts previews the same moves and records their events.
WITH `moves` AS MATERIALIZED (
  SELECT `rid`, `top` + ROW_NUMBER() OVER (PARTITION BY `requirement_id` ORDER BY `old_version`, `created_at`, `rid`) AS `new_version`
  FROM (
    SELECT `rowid` AS `rid`, `requirement_id`, `version` AS `old_version`, `created_at`,
      ROW_NUMBER() OVER (PARTITION BY `requirement_id`, `version` ORDER BY `created_at`, `rowid`) AS `pos`,
      MAX(`version`) OVER (PARTITION BY `requirement_id`) AS `top`
    FROM `response_items`
  )
  WHERE `pos` > 1
)
UPDATE `response_items`
SET
  `version` = (SELECT `new_version` FROM `moves` WHERE `moves`.`rid` = `response_items`.`rowid`),
  `change_history` = json_insert(
    CASE WHEN json_valid(`change_history`) THEN `change_history` ELSE '[]' END,
    '$[#]',
    json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'actor_id', 'migration.0013_response_versions_shipped', 'action', 'renumbered', 'from_version', `version`)
  )
WHERE `rowid` IN (SELECT `rid` FROM `moves`);--> statement-breakpoint
CREATE UNIQUE INDEX `response_items_req_version_idx` ON `response_items` (`requirement_id`,`version`);
