CREATE TRIGGER `requirements_outline_insert` AFTER INSERT ON `requirements`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || NEW.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirements_outline_delete` AFTER DELETE ON `requirements`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || OLD.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirements_outline_update` AFTER UPDATE OF `ordinal`, `kind`, `heading_level`, `heading_level_by`, `source_label`, `requirement_text`, `passage_ids`, `source_reference_ids`, `status` ON `requirements`
WHEN OLD.`ordinal` IS NOT NEW.`ordinal` OR OLD.`kind` IS NOT NEW.`kind` OR OLD.`heading_level` IS NOT NEW.`heading_level` OR OLD.`heading_level_by` IS NOT NEW.`heading_level_by` OR OLD.`source_label` IS NOT NEW.`source_label` OR OLD.`requirement_text` IS NOT NEW.`requirement_text` OR OLD.`passage_ids` IS NOT NEW.`passage_ids` OR OLD.`source_reference_ids` IS NOT NEW.`source_reference_ids` OR (OLD.`status` = 'not_applicable') IS NOT (NEW.`status` = 'not_applicable')
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || NEW.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `requirements_outline_move` AFTER UPDATE OF `rfp_id` ON `requirements`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || OLD.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || NEW.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_passages_outline_insert` AFTER INSERT ON `document_passages`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || NEW.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_passages_outline_delete` AFTER DELETE ON `document_passages`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || OLD.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_passages_outline_update` AFTER UPDATE ON `document_passages`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || NEW.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;--> statement-breakpoint
CREATE TRIGGER `document_passages_outline_move` AFTER UPDATE OF `rfp_id` ON `document_passages`
WHEN OLD.`rfp_id` IS NOT NEW.`rfp_id`
BEGIN
	INSERT INTO `record_revisions` (`scope`, `revision`) VALUES ('outline:' || OLD.`rfp_id`, 1) ON CONFLICT (`scope`) DO UPDATE SET `revision` = `revision` + 1;
END;
