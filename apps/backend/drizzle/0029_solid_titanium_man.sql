CREATE TABLE `tag_placement_policy_pairs` (
	`organization_id` text NOT NULL,
	`position` integer NOT NULL,
	`custom_html_property` text,
	`listener_property` text,
	PRIMARY KEY(`organization_id`, `position`),
	FOREIGN KEY (`organization_id`) REFERENCES `tag_placement_policies`(`organization_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`custom_html_property`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`listener_property`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tag_placement_policy_pairs_html_prop_idx` ON `tag_placement_policy_pairs` (`custom_html_property`);--> statement-breakpoint
CREATE INDEX `tag_placement_policy_pairs_listener_prop_idx` ON `tag_placement_policy_pairs` (`listener_property`);--> statement-breakpoint
INSERT INTO `tag_placement_policy_pairs` ("organization_id", "position", "custom_html_property", "listener_property") SELECT "organization_id", 0, "custom_html_property", "listener_property" FROM `tag_placement_policies` WHERE "mode" = 'split_by_type' AND "custom_html_property" IS NOT NULL AND "listener_property" IS NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tag_placement_policies` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'independent' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_tag_placement_policies`("organization_id", "mode", "updated_at") SELECT "organization_id", "mode", "updated_at" FROM `tag_placement_policies`;--> statement-breakpoint
DROP TABLE `tag_placement_policies`;--> statement-breakpoint
ALTER TABLE `__new_tag_placement_policies` RENAME TO `tag_placement_policies`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
UPDATE `tag_placement_policies` SET "mode" = 'independent' WHERE "mode" = 'split_by_type' AND NOT EXISTS (SELECT 1 FROM `tag_placement_policy_pairs` p WHERE p."organization_id" = `tag_placement_policies`.`organization_id`);