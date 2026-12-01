CREATE TABLE `experiment_cache` (
	`id` text PRIMARY KEY NOT NULL,
	`experiment` text NOT NULL,
	`params` text NOT NULL,
	`code_version` text NOT NULL,
	`blob_key` text NOT NULL,
	`bytes` integer NOT NULL,
	`compute_ms` real NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `experiment_cache_exp_idx` ON `experiment_cache` (`experiment`,`code_version`);--> statement-breakpoint
DROP INDEX `iterations_run_idx`;--> statement-breakpoint
ALTER TABLE `iterations` ADD `tier` text;--> statement-breakpoint
ALTER TABLE `iterations` ADD `wall_ms` real;--> statement-breakpoint
ALTER TABLE `iterations` ADD `row` text;--> statement-breakpoint
CREATE UNIQUE INDEX `iterations_run_k_uq` ON `iterations` (`run_id`,`k`);--> statement-breakpoint
ALTER TABLE `runs` ADD `execution` text DEFAULT 'edge' NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `solver` text DEFAULT 'real' NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `options` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `max_iterations` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `current_iteration` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `outcome` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `summary` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `ip_hash` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `heartbeat_at` integer;--> statement-breakpoint
CREATE INDEX `runs_created_idx` ON `runs` (`created_at`);--> statement-breakpoint
CREATE INDEX `kb_problem_complexity_idx` ON `kb_records` (`problem`,`complexity`);