PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_platform_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`platform` text NOT NULL,
	`platform_id` text,
	`alias` text,
	`gallery_owner` text,
	`gallery_repository` text,
	`consented_by_user_id` text NOT NULL,
	`consented_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
INSERT INTO `__new_platform_consents`("id","property_alias","platform","platform_id","alias","gallery_owner","gallery_repository","consented_by_user_id","consented_at","revoked_at") SELECT lower(hex(randomblob(16))),"property_alias","platform","platform_id",NULL,"gallery_owner","gallery_repository","consented_by_user_id","consented_at","revoked_at" FROM `platform_consents`;--> statement-breakpoint
DROP TABLE `platform_consents`;--> statement-breakpoint
ALTER TABLE `__new_platform_consents` RENAME TO `platform_consents`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `platform_consents_property_platform_id_uidx` ON `platform_consents` (`property_alias`,`platform`,`platform_id`);
