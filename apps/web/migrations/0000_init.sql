CREATE TABLE `iterations` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`k` integer NOT NULL,
	`method` text,
	`h` real,
	`level` text,
	`subtasks` integer,
	`resources` text,
	`complexity` real,
	`error` real,
	`time_ms` real,
	`criteria_met` integer,
	`correction` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `iterations_run_idx` ON `iterations` (`run_id`,`k`);--> statement-breakpoint
CREATE TABLE `kb_records` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text,
	`run_id` text,
	`problem` text NOT NULL,
	`features` text NOT NULL,
	`feature_vector` text NOT NULL,
	`complexity` real NOT NULL,
	`strategy` text NOT NULL,
	`result` text NOT NULL,
	`efficiency` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `kb_problem_idx` ON `kb_records` (`problem`);--> statement-breakpoint
CREATE INDEX `kb_created_idx` ON `kb_records` (`created_at`);--> statement-breakpoint
CREATE TABLE `metrics` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`k` integer,
	`name` text NOT NULL,
	`value` real NOT NULL,
	`unit` text,
	`labels` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `metrics_run_name_idx` ON `metrics` (`run_id`,`name`);--> statement-breakpoint
CREATE TABLE `models` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`version` text NOT NULL,
	`blob_key` text,
	`card` text,
	`metrics` text,
	`active` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `models_kind_idx` ON `models` (`kind`,`active`);--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`strategy_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`plan` text,
	`result` text,
	`result_key` text,
	`efficiency` text,
	`simulated` integer DEFAULT false NOT NULL,
	`error` text,
	`started_at` integer,
	`finished_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`strategy_id`) REFERENCES `strategies`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `runs_task_idx` ON `runs` (`task_id`);--> statement-breakpoint
CREATE INDEX `runs_status_idx` ON `runs` (`status`);--> statement-breakpoint
CREATE TABLE `strategies` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`iteration` integer DEFAULT 0 NOT NULL,
	`method` text NOT NULL,
	`params` text NOT NULL,
	`level` text NOT NULL,
	`resources` text NOT NULL,
	`source` text DEFAULT 'heuristic' NOT NULL,
	`score` real,
	`decision` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `strategies_task_idx` ON `strategies` (`task_id`,`iteration`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`problem` text NOT NULL,
	`spec` text NOT NULL,
	`features` text,
	`complexity` real,
	`tier` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tasks_problem_idx` ON `tasks` (`problem`);--> statement-breakpoint
CREATE INDEX `tasks_created_idx` ON `tasks` (`created_at`);