CREATE TABLE `notification_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`notify_approval_ready` integer DEFAULT true NOT NULL,
	`notify_published` integer DEFAULT true NOT NULL
);
