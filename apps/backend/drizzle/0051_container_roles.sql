CREATE TABLE `gtm_property_relations` (
	`tracking_alias` text NOT NULL,
	`builder_alias` text NOT NULL,
	PRIMARY KEY(`tracking_alias`, `builder_alias`),
	FOREIGN KEY (`tracking_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`builder_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `gtm_property_relations_builder_idx` ON `gtm_property_relations` (`builder_alias`);--> statement-breakpoint
CREATE TABLE `gtm_property_roles` (
	`property_alias` text PRIMARY KEY NOT NULL,
	`builder` integer DEFAULT false NOT NULL,
	`tracking` integer DEFAULT false NOT NULL,
	`scope_type` text DEFAULT 'domain' NOT NULL,
	`scope_host` text,
	`scope_routes` text DEFAULT '[]' NOT NULL,
	`role_confirmed_at` integer,
	`confirmed_by` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`property_alias`) REFERENCES `gtm_properties`(`alias`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `platform_consents` ADD `scope_type` text;--> statement-breakpoint
ALTER TABLE `platform_consents` ADD `scope_host` text;--> statement-breakpoint
ALTER TABLE `platform_consents` ADD `scope_routes` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
-- Migración de los pares 1:1 (tag_placement_policy_pairs, solo con la política en split_by_type):
-- custom_html_property pasa a constructor, listener_property a tracking, la relación entre ambos
-- se conserva y el alcance es el dominio de su base_url. Quedan confirmados: los eligió una persona.
INSERT OR IGNORE INTO `gtm_property_roles` (`property_alias`, `builder`, `tracking`, `scope_type`, `scope_host`, `scope_routes`, `role_confirmed_at`, `confirmed_by`, `updated_at`)
WITH `paired` AS (
	SELECT `pairs`.`custom_html_property` AS `alias`, 1 AS `builder`, 0 AS `tracking`, `policies`.`updated_at` AS `confirmed_at`
	FROM `tag_placement_policy_pairs` AS `pairs`
	JOIN `tag_placement_policies` AS `policies` ON `policies`.`organization_id` = `pairs`.`organization_id`
	WHERE `policies`.`mode` = 'split_by_type' AND `pairs`.`custom_html_property` IS NOT NULL
	UNION ALL
	SELECT `pairs`.`listener_property`, 0, 1, `policies`.`updated_at`
	FROM `tag_placement_policy_pairs` AS `pairs`
	JOIN `tag_placement_policies` AS `policies` ON `policies`.`organization_id` = `pairs`.`organization_id`
	WHERE `policies`.`mode` = 'split_by_type' AND `pairs`.`listener_property` IS NOT NULL
), `with_rest` AS (
	SELECT `paired`.*,
		CASE WHEN instr(`gtm_properties`.`base_url`, '://') > 0
			THEN substr(`gtm_properties`.`base_url`, instr(`gtm_properties`.`base_url`, '://') + 3)
			ELSE `gtm_properties`.`base_url` END AS `rest`
	FROM `paired` JOIN `gtm_properties` ON `gtm_properties`.`alias` = `paired`.`alias`
)
SELECT `alias`, `builder`, `tracking`, 'domain',
	lower(CASE WHEN instr(`rest`, '/') > 0 THEN substr(`rest`, 1, instr(`rest`, '/') - 1) ELSE `rest` END),
	'[]', `confirmed_at`, 'tag_placement_policy_pairs', `confirmed_at`
FROM `with_rest`;
--> statement-breakpoint
INSERT OR IGNORE INTO `gtm_property_relations` (`tracking_alias`, `builder_alias`)
SELECT `pairs`.`listener_property`, `pairs`.`custom_html_property`
FROM `tag_placement_policy_pairs` AS `pairs`
JOIN `tag_placement_policies` AS `policies` ON `policies`.`organization_id` = `pairs`.`organization_id`
WHERE `policies`.`mode` = 'split_by_type' AND `pairs`.`listener_property` IS NOT NULL AND `pairs`.`custom_html_property` IS NOT NULL;
