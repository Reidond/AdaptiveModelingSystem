#!/usr/bin/env node
// Thin launcher for the bundled CLI (built by `pnpm --filter @ams/core build`).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const bundle = new URL("../dist/ams.mjs", import.meta.url);
if (!existsSync(fileURLToPath(bundle))) {
  process.stderr.write(
    `${JSON.stringify({
      error: {
        code: "not_built",
        message: "CLI bundle not found. Run `pnpm --filter @ams/core build` first.",
      },
    })}\n`,
  );
  process.exit(2);
}
await import(bundle.href);
