CREATE TABLE `record_revisions` (
	`scope` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL
);--> statement-breakpoint
CREATE TRIGGER `requirements_revision_insert` AFTER INSERT ON `requirements`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirements_revision_update` AFTER UPDATE ON `requirements`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirements_revision_move` AFTER UPDATE OF `rfp_id` ON `requirements`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirements_revision_delete` AFTER DELETE ON `requirements`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `response_items_revision_insert` AFTER INSERT ON `response_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `response_items_revision_update` AFTER UPDATE ON `response_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `response_items_revision_move` AFTER UPDATE OF `rfp_id` ON `response_items`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `response_items_revision_delete` AFTER DELETE ON `response_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `package_items_revision_insert` AFTER INSERT ON `package_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `package_items_revision_update` AFTER UPDATE ON `package_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `package_items_revision_move` AFTER UPDATE OF `rfp_id` ON `package_items`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `package_items_revision_delete` AFTER DELETE ON `package_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `required_artifacts_revision_insert` AFTER INSERT ON `required_artifacts`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `required_artifacts_revision_update` AFTER UPDATE ON `required_artifacts`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `required_artifacts_revision_move` AFTER UPDATE OF `rfp_id` ON `required_artifacts`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `required_artifacts_revision_delete` AFTER DELETE ON `required_artifacts`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_gates_revision_insert` AFTER INSERT ON `requirement_gates`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_gates_revision_update` AFTER UPDATE ON `requirement_gates`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_gates_revision_move` AFTER UPDATE OF `rfp_id` ON `requirement_gates`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_gates_revision_delete` AFTER DELETE ON `requirement_gates`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `portal_checklists_revision_insert` AFTER INSERT ON `portal_checklists`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `portal_checklists_revision_update` AFTER UPDATE ON `portal_checklists`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `portal_checklists_revision_move` AFTER UPDATE OF `rfp_id` ON `portal_checklists`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `portal_checklists_revision_delete` AFTER DELETE ON `portal_checklists`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_exhibits_revision_insert` AFTER INSERT ON `rfp_exhibits`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_exhibits_revision_update` AFTER UPDATE ON `rfp_exhibits`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_exhibits_revision_move` AFTER UPDATE OF `rfp_id` ON `rfp_exhibits`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_exhibits_revision_delete` AFTER DELETE ON `rfp_exhibits`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `exhibit_ties_revision_insert` AFTER INSERT ON `exhibit_ties`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `exhibit_ties_revision_update` AFTER UPDATE ON `exhibit_ties`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `exhibit_ties_revision_move` AFTER UPDATE OF `rfp_id` ON `exhibit_ties`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `exhibit_ties_revision_delete` AFTER DELETE ON `exhibit_ties`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_opportunities_revision_insert` AFTER INSERT ON `rfp_opportunities`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_opportunities_revision_update` AFTER UPDATE ON `rfp_opportunities`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_opportunities_revision_move` AFTER UPDATE OF `rfp_id` ON `rfp_opportunities`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `rfp_opportunities_revision_delete` AFTER DELETE ON `rfp_opportunities`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `workflow_events_revision_insert` AFTER INSERT ON `workflow_events`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `workflow_events_revision_update` AFTER UPDATE ON `workflow_events`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `workflow_events_revision_move` AFTER UPDATE OF `rfp_id` ON `workflow_events`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `workflow_events_revision_delete` AFTER DELETE ON `workflow_events`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_reads_revision_insert` AFTER INSERT ON `document_reads`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_reads_revision_update` AFTER UPDATE ON `document_reads`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_reads_revision_move` AFTER UPDATE OF `rfp_id` ON `document_reads`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_reads_revision_delete` AFTER DELETE ON `document_reads`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `matrix_notes_revision_insert` AFTER INSERT ON `matrix_notes`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `matrix_notes_revision_update` AFTER UPDATE ON `matrix_notes`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `matrix_notes_revision_move` AFTER UPDATE OF `rfp_id` ON `matrix_notes`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `matrix_notes_revision_delete` AFTER DELETE ON `matrix_notes`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_links_revision_insert` AFTER INSERT ON `requirement_links`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_links_revision_update` AFTER UPDATE ON `requirement_links`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(NEW.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_links_revision_move` AFTER UPDATE OF `rfp_id` ON `requirement_links`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirement_links_revision_delete` AFTER DELETE ON `requirement_links`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES (coalesce(OLD.`rfp_id`, 'team'), 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `content_items_revision_insert` AFTER INSERT ON `content_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `content_items_revision_update` AFTER UPDATE ON `content_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `content_items_revision_delete` AFTER DELETE ON `content_items`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `content_item_versions_revision_insert` AFTER INSERT ON `content_item_versions`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `content_item_versions_revision_update` AFTER UPDATE ON `content_item_versions`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `content_item_versions_revision_delete` AFTER DELETE ON `content_item_versions`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `people_revision_insert` AFTER INSERT ON `people`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `people_revision_update` AFTER UPDATE ON `people`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `people_revision_delete` AFTER DELETE ON `people`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `domain_owners_revision_insert` AFTER INSERT ON `domain_owners`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `domain_owners_revision_update` AFTER UPDATE ON `domain_owners`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `domain_owners_revision_delete` AFTER DELETE ON `domain_owners`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `departments_revision_insert` AFTER INSERT ON `departments`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `departments_revision_update` AFTER UPDATE ON `departments`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `departments_revision_delete` AFTER DELETE ON `departments`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `source_references_revision_insert` AFTER INSERT ON `source_references`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `source_references_revision_update` AFTER UPDATE ON `source_references`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `source_references_revision_delete` AFTER DELETE ON `source_references`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('team', 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;
