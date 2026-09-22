CREATE TABLE `ai_runs` (
	`ai_run_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text,
	`correlation_id` text NOT NULL,
	`task_id` text NOT NULL,
	`task_version` text NOT NULL,
	`kind` text NOT NULL,
	`provider` text NOT NULL,
	`model_id` text NOT NULL,
	`tier` text,
	`judge_adapter` text,
	`prompt_hash` text NOT NULL,
	`schema_version` text NOT NULL,
	`retrieval_snapshot_id` text,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	`latency_ms` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`output` text,
	`error` text,
	`generated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_runs_rfp_idx` ON `ai_runs` (`rfp_id`);--> statement-breakpoint
CREATE INDEX `ai_runs_provider_idx` ON `ai_runs` (`provider`);--> statement-breakpoint
CREATE TABLE `bid_decisions` (
	`bid_decision_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`decision` text NOT NULL,
	`decision_source` text NOT NULL,
	`decision_owner_id` text NOT NULL,
	`decided_at` text NOT NULL,
	`rationale` text NOT NULL,
	`conditions` text DEFAULT '[]' NOT NULL,
	`system_recommendation` text NOT NULL,
	`decision_package_id` text,
	`override_flag` integer DEFAULT false NOT NULL,
	`override_reason` text,
	`evidence_reference_ids` text DEFAULT '[]' NOT NULL,
	`next_action` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `content_items` (
	`content_item_id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`content_type` text NOT NULL,
	`content_text_or_reference` text NOT NULL,
	`content_hash` text NOT NULL,
	`trust_status` text DEFAULT 'imported_unreviewed' NOT NULL,
	`line_of_business_tags` text DEFAULT '[]' NOT NULL,
	`domain_tags` text DEFAULT '[]' NOT NULL,
	`origin` text NOT NULL,
	`origin_ref` text,
	`usage_count` integer,
	`last_used_at` text,
	`owner_id` text,
	`approver_id` text,
	`last_reviewed_at` text,
	`next_review_due_at` text,
	`review_cadence` text,
	`usage_conditions` text,
	`metadata` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `content_items_origin_idx` ON `content_items` (`origin`);--> statement-breakpoint
CREATE INDEX `content_items_hash_idx` ON `content_items` (`content_hash`);--> statement-breakpoint
CREATE TABLE `document_chunks` (
	`chunk_id` text PRIMARY KEY NOT NULL,
	`package_item_id` text NOT NULL,
	`rfp_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`locator_type` text NOT NULL,
	`locator_value` text NOT NULL,
	`text` text NOT NULL,
	`char_count` integer NOT NULL,
	FOREIGN KEY (`package_item_id`) REFERENCES `package_items`(`package_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `document_chunks_item_idx` ON `document_chunks` (`package_item_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `domain_owners` (
	`domain_owner_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`domain` text NOT NULL,
	`subdomain` text,
	`line_of_business` text,
	`role_type` text NOT NULL,
	`effective_from` text NOT NULL,
	`effective_to` text,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `extracted_fields` (
	`extracted_field_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`field_name` text NOT NULL,
	`extracted_value` text,
	`normalized_value` text,
	`confidence` real NOT NULL,
	`status` text NOT NULL,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`human_value` text,
	`confirmed_by` text,
	`confirmed_at` text,
	`notes` text,
	`ai_run_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `extracted_fields_rfp_idx` ON `extracted_fields` (`rfp_id`);--> statement-breakpoint
CREATE TABLE `facts_registry` (
	`fact_id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`value_text` text NOT NULL,
	`value_number` real,
	`unit` text,
	`source` text NOT NULL,
	`governance` text NOT NULL,
	`as_of` text,
	`note` text
);
--> statement-breakpoint
CREATE TABLE `intake_events` (
	`intake_event_id` text PRIMARY KEY NOT NULL,
	`received_datetime` text NOT NULL,
	`source_channel` text NOT NULL,
	`source_name` text,
	`sender_name` text,
	`sender_email` text,
	`subject_line` text,
	`raw_message_reference` text,
	`portal_name` text,
	`portal_url` text,
	`state` text DEFAULT 'received' NOT NULL,
	`classification` text DEFAULT 'unclassified' NOT NULL,
	`recommended_action` text,
	`recommended_owner_id` text,
	`recommended_line_of_business` text,
	`recommendation_confidence` real,
	`recommendation_rationale` text,
	`human_review_required` integer DEFAULT true NOT NULL,
	`review_outcome` text,
	`reviewed_by` text,
	`reviewed_at` text,
	`converted_rfp_id` text,
	`duplicate_of_intake_event_id` text,
	`ai_run_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`job_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`rfp_id` text,
	`correlation_id` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`progress` real DEFAULT 0 NOT NULL,
	`progress_message` text,
	`result` text,
	`error` text,
	`created_at` text NOT NULL,
	`started_at` text,
	`finished_at` text
);
--> statement-breakpoint
CREATE INDEX `jobs_status_idx` ON `jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `outcome_records` (
	`outcome_record_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`deal_status` text,
	`rfp_disposition` text,
	`reconciliation_status` text DEFAULT 'pending_confirmation' NOT NULL,
	`final_outcome` text,
	`outcome_reason` text,
	`confirmed_by` text,
	`confirmed_at` text,
	`client_feedback` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `package_items` (
	`package_item_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`source_type` text NOT NULL,
	`original_filename` text,
	`normalized_display_name` text NOT NULL,
	`portal_section_name` text,
	`mime_type` text,
	`checksum` text,
	`source_url` text,
	`downloaded_or_captured_at` text NOT NULL,
	`captured_by` text NOT NULL,
	`version_status` text DEFAULT 'unknown' NOT NULL,
	`supersedes_package_item_id` text,
	`required_for_response` integer DEFAULT false NOT NULL,
	`document_type` text DEFAULT 'unknown' NOT NULL,
	`capture_completeness` text DEFAULT 'full' NOT NULL,
	`storage_reference` text NOT NULL,
	`size_bytes` integer,
	`page_count` integer,
	`text_extracted_at` text,
	`ai_run_id` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `package_items_rfp_idx` ON `package_items` (`rfp_id`);--> statement-breakpoint
CREATE TABLE `people` (
	`person_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text,
	`department` text,
	`title` text,
	`rfp_responsibility` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `portal_checklists` (
	`portal_checklist_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`portal_name` text,
	`portal_url` text,
	`downloadable_files_checked` integer DEFAULT false NOT NULL,
	`questionnaire_sections_checked` integer DEFAULT false NOT NULL,
	`upload_sections_checked` integer DEFAULT false NOT NULL,
	`q_and_a_checked` integer DEFAULT false NOT NULL,
	`addenda_checked` integer DEFAULT false NOT NULL,
	`submission_instructions_checked` integer DEFAULT false NOT NULL,
	`non_downloadable_content_captured` integer DEFAULT false NOT NULL,
	`hidden_tabs_or_sections_checked` integer DEFAULT false NOT NULL,
	`character_limits_checked` integer DEFAULT false NOT NULL,
	`package_complete` integer DEFAULT false NOT NULL,
	`known_gaps` text DEFAULT '[]' NOT NULL,
	`access_blockers` text DEFAULT '[]' NOT NULL,
	`attested_by` text,
	`attested_at` text,
	`last_checked_at` text,
	`new_updates_found` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pre_decision_work_authorizations` (
	`authorization_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`authorized_by` text NOT NULL,
	`authorized_at` text NOT NULL,
	`decision_due_at` text NOT NULL,
	`permitted_task_types` text DEFAULT '[]' NOT NULL,
	`prohibited_task_types` text DEFAULT '[]' NOT NULL,
	`effort_cap_hours` real NOT NULL,
	`actual_effort_hours` real DEFAULT 0 NOT NULL,
	`expiration_at` text NOT NULL,
	`escalation_owner_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `project_milestones` (
	`milestone_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`milestone_type` text NOT NULL,
	`title` text NOT NULL,
	`planned_at` text NOT NULL,
	`actual_at` text,
	`status` text DEFAULT 'not_started' NOT NULL,
	`owner_id` text,
	`owner_role` text,
	`source_deadline` integer DEFAULT false NOT NULL,
	`escalation_rule_id` text,
	`ai_run_id` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `project_milestones_rfp_idx` ON `project_milestones` (`rfp_id`,`planned_at`);--> statement-breakpoint
CREATE TABLE `required_artifacts` (
	`required_artifact_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`name` text NOT NULL,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`provided` integer DEFAULT false NOT NULL,
	`ai_run_id` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `requirement_gates` (
	`gate_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`gate_category` text NOT NULL,
	`system_classification` text NOT NULL,
	`system_rationale` text NOT NULL,
	`confidence` real NOT NULL,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`final_disposition` text DEFAULT 'unresolved' NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`decision_notes` text,
	`ai_run_id` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `requirement_gates_rfp_idx` ON `requirement_gates` (`rfp_id`);--> statement-breakpoint
CREATE TABLE `requirements` (
	`requirement_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`parent_requirement_id` text,
	`ordinal` integer DEFAULT 0 NOT NULL,
	`requirement_text` text NOT NULL,
	`normalized_requirement` text NOT NULL,
	`category` text NOT NULL,
	`kind` text DEFAULT 'question' NOT NULL,
	`mandatory_level` text DEFAULT 'unknown' NOT NULL,
	`response_type` text DEFAULT 'narrative' NOT NULL,
	`character_limit` integer,
	`page_limit` real,
	`evaluation_weight` real,
	`source_label` text,
	`answer_slot` text,
	`proposed_domain_owner_id` text,
	`status` text DEFAULT 'unreviewed' NOT NULL,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`ai_run_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `requirements_rfp_idx` ON `requirements` (`rfp_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `response_items` (
	`response_item_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`response_text` text NOT NULL,
	`status` text DEFAULT 'drafted' NOT NULL,
	`source_content_item_ids` text DEFAULT '[]' NOT NULL,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`claims` text DEFAULT '[]' NOT NULL,
	`confidence_profile` text,
	`unsupported_inferences` text DEFAULT '[]' NOT NULL,
	`required_domain_reviews` text DEFAULT '[]' NOT NULL,
	`governance_flags` text DEFAULT '[]' NOT NULL,
	`risk_score` real,
	`retrieval_snapshot_id` text,
	`ai_run_id` text,
	`edited_by` text,
	`edited_at` text,
	`owner_approved_by` text,
	`owner_approved_at` text,
	`final_approved_at` text,
	`change_history` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requirement_id`) REFERENCES `requirements`(`requirement_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `response_items_rfp_idx` ON `response_items` (`rfp_id`);--> statement-breakpoint
CREATE INDEX `response_items_req_idx` ON `response_items` (`requirement_id`);--> statement-breakpoint
CREATE TABLE `retrieval_snapshots` (
	`retrieval_snapshot_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text NOT NULL,
	`query` text NOT NULL,
	`filters` text DEFAULT '{}' NOT NULL,
	`source_set` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rfp_opportunities` (
	`rfp_id` text PRIMARY KEY NOT NULL,
	`intake_event_id` text,
	`zoho_rfp_record_id` text,
	`zoho_deal_id` text,
	`rfp_name` text NOT NULL,
	`solicitation_number` text,
	`issuer_name` text NOT NULL,
	`account_id` text,
	`account_type` text DEFAULT 'unknown' NOT NULL,
	`line_of_business` text DEFAULT 'OTHER' NOT NULL,
	`service_scope` text DEFAULT '[]' NOT NULL,
	`opportunity_owner_id` text,
	`rfp_lead_id` text,
	`proposal_writer_ids` text DEFAULT '[]' NOT NULL,
	`lifecycle_state` text DEFAULT 'package_acquisition' NOT NULL,
	`package_completeness_state` text DEFAULT 'not_started' NOT NULL,
	`decision_state` text DEFAULT 'not_started' NOT NULL,
	`submission_state` text DEFAULT 'not_started' NOT NULL,
	`release_datetime` text,
	`questions_deadline` text,
	`q_and_a_release_datetime` text,
	`pre_bid_datetime` text,
	`submission_deadline` text,
	`submission_timezone` text,
	`submission_method` text DEFAULT '[]' NOT NULL,
	`estimated_annual_value_usd` real,
	`estimated_total_value_usd` real,
	`value_source` text,
	`strategic_value` text DEFAULT 'unknown' NOT NULL,
	`complexity_candidate` text DEFAULT 'unknown' NOT NULL,
	`support_tier` text,
	`work_started_before_decision` integer DEFAULT false NOT NULL,
	`risk_summary` text,
	`next_action` text,
	`next_action_due_at` text,
	`blocker` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`intake_event_id`) REFERENCES `intake_events`(`intake_event_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sme_questions` (
	`sme_question_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`requirement_id` text,
	`response_item_id` text,
	`domain` text NOT NULL,
	`sme_person_id` text,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`dispatch_approved_by` text,
	`dispatch_approved_at` text,
	`due_at` text,
	`answered_at` text,
	`answer_text` text,
	`ai_run_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sme_person_id`) REFERENCES `people`(`person_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sme_questions_rfp_idx` ON `sme_questions` (`rfp_id`);--> statement-breakpoint
CREATE TABLE `source_references` (
	`source_reference_id` text PRIMARY KEY NOT NULL,
	`source_object_type` text NOT NULL,
	`source_object_id` text NOT NULL,
	`locator_type` text NOT NULL,
	`locator_value` text NOT NULL,
	`evidence_text` text,
	`checksum` text,
	`captured_at` text NOT NULL,
	`captured_by` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `source_references_object_idx` ON `source_references` (`source_object_type`,`source_object_id`);--> statement-breakpoint
CREATE TABLE `submission_authorizations` (
	`submission_authorization_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`package_version` text NOT NULL,
	`package_checksum` text NOT NULL,
	`submission_method` text NOT NULL,
	`authorized_by` text NOT NULL,
	`authorized_at` text NOT NULL,
	`conditions` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'authorized' NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `submission_receipts` (
	`submission_receipt_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`submitted_at` text NOT NULL,
	`submission_method` text NOT NULL,
	`submitted_by` text NOT NULL,
	`confirmation_type` text NOT NULL,
	`confirmation_identifier` text,
	`evidence_references` text DEFAULT '[]' NOT NULL,
	`delivery_status` text DEFAULT 'unknown' NOT NULL,
	`owner_notified_at` text,
	`zoho_updated_at` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `support_tier_assignments` (
	`support_tier_assignment_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`recommended_tier` text NOT NULL,
	`recommendation_rationale` text,
	`assigned_tier` text NOT NULL,
	`assigned_by` text NOT NULL,
	`assigned_at` text NOT NULL,
	`override_flag` integer DEFAULT false NOT NULL,
	`override_reason` text,
	`service_package_version` text DEFAULT 'proposed-1.0.0' NOT NULL,
	`deliverables` text DEFAULT '[]' NOT NULL,
	`capacity_impact` text DEFAULT '' NOT NULL,
	`ai_run_id` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`task_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`milestone_id` text,
	`task_type` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`owner_id` text,
	`owner_role` text,
	`backup_owner_id` text,
	`start_at` text NOT NULL,
	`due_at` text NOT NULL,
	`completed_at` text,
	`status` text DEFAULT 'not_started' NOT NULL,
	`dependency_task_ids` text DEFAULT '[]' NOT NULL,
	`required_artifact_type` text,
	`support_tier_source` integer DEFAULT false NOT NULL,
	`escalation_status` text DEFAULT 'none' NOT NULL,
	`effort_hours_low` real,
	`effort_hours_high` real,
	`ai_run_id` text,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tasks_rfp_idx` ON `tasks` (`rfp_id`,`due_at`);--> statement-breakpoint
CREATE TABLE `triage_decision_packages` (
	`decision_package_id` text PRIMARY KEY NOT NULL,
	`rfp_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`package_completeness_summary` text NOT NULL,
	`executive_summary` text NOT NULL,
	`gate_summary` text NOT NULL,
	`attractiveness_summary` text NOT NULL,
	`delivery_feasibility_summary` text NOT NULL,
	`risk_summary` text NOT NULL,
	`missing_information` text DEFAULT '[]' NOT NULL,
	`recommended_decision` text NOT NULL,
	`recommended_support_tier` text NOT NULL,
	`recommendation_confidence` real NOT NULL,
	`dimension_scores` text DEFAULT '{}' NOT NULL,
	`material_assumptions` text DEFAULT '[]' NOT NULL,
	`required_decision_owner_id` text,
	`decision_due_at` text,
	`source_reference_ids` text DEFAULT '[]' NOT NULL,
	`ai_run_id` text,
	`generated_at` text NOT NULL,
	FOREIGN KEY (`rfp_id`) REFERENCES `rfp_opportunities`(`rfp_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `triage_pkg_rfp_version_idx` ON `triage_decision_packages` (`rfp_id`,`version`);--> statement-breakpoint
CREATE TABLE `verification_ledger` (
	`ledger_id` text PRIMARY KEY NOT NULL,
	`content_item_id` text NOT NULL,
	`from_trust_status` text NOT NULL,
	`to_trust_status` text NOT NULL,
	`actor_id` text NOT NULL,
	`note` text,
	`at` text NOT NULL,
	FOREIGN KEY (`content_item_id`) REFERENCES `content_items`(`content_item_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `workflow_events` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`event_id` text NOT NULL,
	`correlation_id` text NOT NULL,
	`rfp_id` text,
	`intake_event_id` text,
	`event_type` text NOT NULL,
	`previous_state` text,
	`new_state` text,
	`actor_type` text NOT NULL,
	`actor_id` text NOT NULL,
	`event_at` text NOT NULL,
	`reason` text,
	`related_object_type` text,
	`related_object_id` text,
	`metadata` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_events_event_id_unique` ON `workflow_events` (`event_id`);--> statement-breakpoint
CREATE INDEX `workflow_events_rfp_idx` ON `workflow_events` (`rfp_id`,`sequence`);