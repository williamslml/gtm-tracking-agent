CREATE INDEX `event_contracts_emitter_property_idx` ON `event_contracts` (`emitter_property`);--> statement-breakpoint
CREATE INDEX `event_contracts_receiver_property_idx` ON `event_contracts` (`receiver_property`);--> statement-breakpoint
CREATE INDEX `gtm_properties_organization_id_idx` ON `gtm_properties` (`organization_id`);--> statement-breakpoint
CREATE INDEX `pending_items_property_alias_idx` ON `pending_items` (`property_alias`);--> statement-breakpoint
CREATE INDEX `publish_history_property_alias_idx` ON `publish_history` (`property_alias`);--> statement-breakpoint
CREATE INDEX `published_events_catalog_property_alias_idx` ON `published_events_catalog` (`property_alias`);--> statement-breakpoint
CREATE INDEX `rejections_property_alias_idx` ON `rejections` (`property_alias`);