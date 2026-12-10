CREATE TABLE `ga4_metrics_baselines` (
	`property_alias` text NOT NULL,
	`event_name` text NOT NULL,
	`day_of_week` integer NOT NULL,
	`hour` integer NOT NULL,
	`median` real NOT NULL,
	`mad` real NOT NULL,
	`n` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`property_alias`, `event_name`, `day_of_week`, `hour`),
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ga4_metrics_hourly` (
	`property_alias` text NOT NULL,
	`hora_local` text NOT NULL,
	`event_name` text NOT NULL,
	`count` integer NOT NULL,
	`data_state` text DEFAULT 'exact' NOT NULL,
	`sampling_space_size` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`property_alias`, `hora_local`, `event_name`),
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ga4_metrics_hourly_alias_hora_idx` ON `ga4_metrics_hourly` (`property_alias`,`hora_local`);--> statement-breakpoint
ALTER TABLE `ga4_property_mappings` ADD `last_collected_at` integer;--> statement-breakpoint
ALTER TABLE `ga4_property_mappings` ADD `last_census_at` integer;--> statement-breakpoint
ALTER TABLE `ga4_property_mappings` ADD `last_property_quota` text;