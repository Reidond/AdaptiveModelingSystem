import { inject } from "vitest";
import { installBypass } from "./bypass.ts";

// Runs in every test worker before the test files: adds `x-ams-bypass` to requests to the target when AMS_WAF_BYPASS is set.
installBypass(inject("baseUrl"), process.env.AMS_WAF_BYPASS);
