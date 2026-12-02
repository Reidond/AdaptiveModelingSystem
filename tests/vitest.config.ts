import { defineConfig } from "vitest/config";

// Black-box integration tests: they spawn the `ams` CLI as a process and talk HTTP to a running
// server (local `cf dev`, or any deployed URL via E2E_BASE_URL). No test imports product code.
export default defineConfig({
  test: {
    include: ["tests/**/*.int.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    // adds the WAF bypass header to requests to the target when AMS_WAF_BYPASS is set (tests/bypass.ts)
    setupFiles: ["tests/bypass-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
