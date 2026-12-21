ALTER TABLE `content_items` ADD `writer_id` text REFERENCES people(person_id);--> statement-breakpoint
ALTER TABLE `fact_stewardship` ADD `writer_id` text REFERENCES people(person_id);