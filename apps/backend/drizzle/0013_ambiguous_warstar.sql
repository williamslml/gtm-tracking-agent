CREATE TABLE `tag_placement_policies` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'independent' NOT NULL,
	`custom_html_property` text,
	`listener_property` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`custom_html_property`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`listener_property`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE no action
);
