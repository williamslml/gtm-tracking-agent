CREATE TABLE `element_picks` (
	`id` text PRIMARY KEY NOT NULL,
	`property_alias` text NOT NULL,
	`base_url` text NOT NULL,
	`trigger_type` text NOT NULL,
	`purpose` text NOT NULL,
	`draft_event_config` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`result` text,
	`requested_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`fulfilled_at` integer
);
