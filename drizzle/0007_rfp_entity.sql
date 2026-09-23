ALTER TABLE `rfp_opportunities` ADD `entity` text;--> statement-breakpoint
UPDATE `rfp_opportunities` SET `entity` = CASE `line_of_business` WHEN 'TSI_CANADA' THEN 'TSI_CANADA' WHEN 'DEBTNEXT' THEN 'DEBTNEXT' WHEN 'VETVANTAGE' THEN 'VETVANTAGE' WHEN 'LOAN_SERVICING' THEN 'UAS' ELSE 'TSI' END;
