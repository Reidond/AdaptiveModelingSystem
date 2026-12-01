/**
 * Parsed JSON from a black-box surface (CLI stdout, HTTP body) is deliberately untyped: tests
 * assert on shape instead of importing product types.
 */
// biome-ignore lint/suspicious/noExplicitAny: see above — avoids coupling tests to product types
export type Json = any;
