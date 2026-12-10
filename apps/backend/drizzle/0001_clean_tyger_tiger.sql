CREATE TABLE `user_model_config` (
	`user_id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`selected_model` text NOT NULL,
	`api_key_encrypted` text NOT NULL,
	`connected_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
