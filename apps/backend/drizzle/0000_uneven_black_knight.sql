CREATE TABLE `agent_managed_entities` (
	`gtm_entity_id` text NOT NULL,
	`property_alias` text NOT NULL,
	`entity_type` text NOT NULL,
	`created_by_agent_at` integer NOT NULL,
	PRIMARY KEY(`gtm_entity_id`, `property_alias`)
);
--> statement-breakpoint
CREATE TABLE `gtm_properties` (
	`alias` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`container_id` text NOT NULL,
	`credentials_ref` text NOT NULL,
	`active_workspace_id` text,
	`qa_environment_id` text
);
