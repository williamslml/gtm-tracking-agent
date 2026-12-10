CREATE TABLE `organization_deletion_requests` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`requested_at` integer NOT NULL,
	`requested_by` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
