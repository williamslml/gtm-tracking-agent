CREATE TABLE `ga4_alert_history` (
	`rule_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`property_alias` text NOT NULL,
	`event_name` text NOT NULL,
	`last_sent_at` integer NOT NULL,
	PRIMARY KEY(`rule_id`, `property_alias`, `event_name`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ga4_alert_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`property_alias` text NOT NULL,
	`min_severity` text DEFAULT 'attention' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`cooldown_hours` integer DEFAULT 6 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ga4_alert_rules_property_alias_uidx` ON `ga4_alert_rules` (`property_alias`);--> statement-breakpoint
CREATE INDEX `ga4_alert_rules_organization_id_idx` ON `ga4_alert_rules` (`organization_id`);--> statement-breakpoint
ALTER TABLE `notification_preferences` ADD `notify_ga4_alerts` integer DEFAULT true NOT NULL;