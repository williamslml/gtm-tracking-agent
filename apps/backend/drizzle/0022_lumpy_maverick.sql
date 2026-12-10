CREATE TABLE `organization_google_connections` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`google_account_id` text NOT NULL,
	`connected_by_user_id` text NOT NULL,
	`connected_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connected_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_google_connections_google_account_uidx` ON `organization_google_connections` (`google_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_google_connections_account_uidx` ON `organization_google_connections` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `gtm_properties_active_location_uidx` ON `gtm_properties` (`account_id`,`container_id`) WHERE "gtm_properties"."disconnected_at" is null;