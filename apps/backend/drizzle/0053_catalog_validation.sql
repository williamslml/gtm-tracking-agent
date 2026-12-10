CREATE TABLE `catalog_event_validation_state` (
	`catalog_event_id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`frequency_hours` integer,
	`last_attempt_at` integer,
	`last_outcome` text,
	`last_validated_at` integer,
	`last_result_id` text,
	`failing_since` integer,
	`failure_notified_at` integer,
	`ga4_status` text,
	`ga4_status_at` integer,
	`ga4_drop_detected_at` integer,
	`correction_started_at` integer,
	`correction_started_by` text,
	`correction_baseline` text,
	`queued_at` integer,
	FOREIGN KEY (`catalog_event_id`) REFERENCES `published_events_catalog`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `catalog_event_validation_state_property_alias_idx` ON `catalog_event_validation_state` (`property_alias`);--> statement-breakpoint
CREATE TABLE `catalog_event_validations` (
	`id` text PRIMARY KEY NOT NULL,
	`catalog_event_id` text NOT NULL,
	`property_alias` text NOT NULL,
	`trigger` text NOT NULL,
	`requested_by` text,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`outcome` text NOT NULL,
	`reason` text NOT NULL,
	`checked_via` text,
	`evidence` text,
	`possible_false_alarm` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`catalog_event_id`) REFERENCES `published_events_catalog`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `catalog_event_validations_event_finished_idx` ON `catalog_event_validations` (`catalog_event_id`,`finished_at`);--> statement-breakpoint
CREATE INDEX `catalog_event_validations_property_alias_idx` ON `catalog_event_validations` (`property_alias`);--> statement-breakpoint
CREATE TABLE `property_validation_settings` (
	`property_alias` text PRIMARY KEY NOT NULL,
	`frequency_hours` integer DEFAULT 24 NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `notification_preferences` ADD `notify_validation_failures` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `published_events_catalog` ADD `config_fingerprint` text;