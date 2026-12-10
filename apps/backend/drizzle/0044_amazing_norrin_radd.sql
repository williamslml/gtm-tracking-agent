CREATE TABLE `ga4_event_params_hourly` (
	`property_alias` text NOT NULL,
	`hora_local` text NOT NULL,
	`event_name` text NOT NULL,
	`device_category` text NOT NULL,
	`platform` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`property_alias`, `hora_local`, `event_name`, `device_category`, `platform`),
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ga4_event_params_hourly_alias_hora_idx` ON `ga4_event_params_hourly` (`property_alias`,`hora_local`);--> statement-breakpoint
CREATE TABLE `ga4_metrics_property_daily` (
	`property_alias` text NOT NULL,
	`date` text NOT NULL,
	`active_users` integer DEFAULT 0 NOT NULL,
	`sessions` integer DEFAULT 0 NOT NULL,
	`total_revenue` real DEFAULT 0 NOT NULL,
	`conversions` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`property_alias`, `date`),
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ga4_metrics_property_daily_alias_date_idx` ON `ga4_metrics_property_daily` (`property_alias`,`date`);--> statement-breakpoint
ALTER TABLE `gtm_properties` ADD `tracking_sdk_tag_id` text;