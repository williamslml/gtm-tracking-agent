CREATE TABLE `event_contracts` (
	`id` text PRIMARY KEY NOT NULL,
	`event_name` text NOT NULL,
	`emitter_property` text NOT NULL,
	`emitter_item_id` text,
	`receiver_property` text NOT NULL,
	`receiver_item_id` text,
	`parameters_schema` text NOT NULL,
	`mechanism` text NOT NULL
);
