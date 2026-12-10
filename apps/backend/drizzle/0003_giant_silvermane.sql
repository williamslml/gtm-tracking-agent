CREATE TABLE `pending_items` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`entity_name` text NOT NULL,
	`requested_at` integer NOT NULL,
	`qa_status` text DEFAULT 'pending' NOT NULL,
	`qa_spec` text,
	`last_qa_result` text
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_event_contracts` (
	`id` text PRIMARY KEY NOT NULL,
	`event_name` text NOT NULL,
	`emitter_property` text NOT NULL,
	`emitter_item_id` text,
	`receiver_property` text NOT NULL,
	`receiver_item_id` text,
	`parameters_schema` text NOT NULL,
	`mechanism` text NOT NULL,
	FOREIGN KEY (`emitter_item_id`) REFERENCES `pending_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`receiver_item_id`) REFERENCES `pending_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_event_contracts`("id", "event_name", "emitter_property", "emitter_item_id", "receiver_property", "receiver_item_id", "parameters_schema", "mechanism") SELECT "id", "event_name", "emitter_property", "emitter_item_id", "receiver_property", "receiver_item_id", "parameters_schema", "mechanism" FROM `event_contracts`;--> statement-breakpoint
DROP TABLE `event_contracts`;--> statement-breakpoint
ALTER TABLE `__new_event_contracts` RENAME TO `event_contracts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;