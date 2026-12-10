CREATE TABLE `platform_consents` (
	`property_alias` text NOT NULL,
	`platform` text NOT NULL,
	`platform_id` text,
	`consented_by_user_id` text NOT NULL,
	`consented_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `platform_consents_property_platform_uidx` ON `platform_consents` (`property_alias`,`platform`);