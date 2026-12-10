CREATE TABLE `knowledge_event_parameters` (
	`organization_id` text NOT NULL,
	`event_id` text NOT NULL,
	`parameter_id` text NOT NULL,
	PRIMARY KEY(`event_id`, `parameter_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `knowledge_events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parameter_id`) REFERENCES `knowledge_parameters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `knowledge_event_parameters_organization_id_idx` ON `knowledge_event_parameters` (`organization_id`);--> statement-breakpoint
CREATE INDEX `knowledge_event_parameters_parameter_id_idx` ON `knowledge_event_parameters` (`parameter_id`);