/**
 * Zod compiles object parsers with `new Function`. The page's Content-Security-Policy has no 'unsafe-eval', and even
 * the probe for eval support is reported as a violation: parse interpretively. Import this module *before*
 * `@ams/core` (whose schemas are built at load time) in every main-thread module that parses with them.
 * (Web Workers carry no CSP of their own — their scripts are served without one — so they need nothing.)
 */
import { config } from "zod/v4/core";

config({ jitless: true });
