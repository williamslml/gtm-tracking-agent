CREATE TABLE `gtm_property_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL,
	`account_id` text,
	`linked_by_user_id` text,
	`linked_at` integer NOT NULL,
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`linked_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gtm_property_credentials_property_kind_uidx` ON `gtm_property_credentials` (`property_alias`,`kind`);