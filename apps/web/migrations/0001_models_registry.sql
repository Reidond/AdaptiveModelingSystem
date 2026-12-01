ALTER TABLE `models` ADD `status` text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE `models` ADD `curves` text;--> statement-breakpoint
ALTER TABLE `models` ADD `training_run_id` text;