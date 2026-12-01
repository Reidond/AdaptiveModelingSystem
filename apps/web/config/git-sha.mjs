// Build-time helper for cloudflare.config.ts. Plain JS on purpose: it needs Node APIs, and the
// Worker typecheck (which also loads cloudflare.config.ts) must not depend on Node typings.
import { execSync } from "node:child_process";

/** Short git sha of the build (CI: GITHUB_SHA); `unknown` outside a git checkout. */
export function gitSha() {
  const fromCi = process.env.GITHUB_SHA;
  if (fromCi) return fromCi.slice(0, 7);
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}
