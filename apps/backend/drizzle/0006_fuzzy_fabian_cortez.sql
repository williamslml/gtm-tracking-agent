CREATE TABLE `rejections` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`workspace_id` text NOT NULL,
	`rejected_by` text NOT NULL,
	`rejected_at` integer NOT NULL,
	`note` text
);
--> statement-breakpoint
ALTER TABLE `agent_managed_entities` ADD `pause_reason` text;