ALTER TABLE `document_imports` ADD `kind` text DEFAULT 'word' NOT NULL;--> statement-breakpoint
ALTER TABLE `document_imports` ADD `package_item_id` text REFERENCES package_items(package_item_id);