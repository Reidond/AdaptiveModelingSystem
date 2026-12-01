/**
 * Parses an integer query parameter for public list endpoints and clamps it to `[min, max]`.
 * Missing, non-numeric or non-finite values fall back to `fallback`; fractions are truncated.
 * Never lets a caller turn a list into an unbounded SQL query (`LIMIT -1` means "no limit" in SQLite).
 */
export function boundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  const value = Number.isFinite(n) ? Math.trunc(n) : fallback;
  return Math.min(Math.max(value, min), max);
}
