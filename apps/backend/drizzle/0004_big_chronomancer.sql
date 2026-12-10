CREATE TABLE `approval_records` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`action` text NOT NULL,
	`container_version_id` text NOT NULL,
	`approved_by` text NOT NULL,
	`approved_at` integer NOT NULL,
	`used_at` integer
);
--> statement-breakpoint
CREATE TABLE `publish_history` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`container_version_id` text NOT NULL,
	`published_at` integer NOT NULL,
	`approved_by` text NOT NULL,
	`is_rollback` integer DEFAULT false NOT NULL,
	`rolled_back_from_version_id` text
);
--> statement-breakpoint
CREATE TABLE `published_events_catalog` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`event_name` text NOT NULL,
	`tag_name` text NOT NULL,
	`tag_type` text,
	`trigger_name` text NOT NULL,
	`trigger_type` text,
	`trigger_condition` text NOT NULL,
	`trigger_condition_detail` text,
	`parameters` text NOT NULL,
	`status` text NOT NULL,
	`container_version_id` text NOT NULL,
	`published_at` integer NOT NULL,
	`approved_by` text NOT NULL,
	`qa_evidence_url` text
);
