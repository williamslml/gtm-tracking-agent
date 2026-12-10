CREATE TABLE `ga4_property_mappings` (
	`property_alias` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`ga4_property_id` text NOT NULL,
	`measurement_id` text NOT NULL,
	`timezone` text NOT NULL,
	`is_default` integer DEFAULT true NOT NULL,
	`state` text DEFAULT 'warning' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ga4_property_mappings_organization_id_idx` ON `ga4_property_mappings` (`organization_id`);