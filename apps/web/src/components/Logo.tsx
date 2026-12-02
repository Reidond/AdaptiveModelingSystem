/**
 * The AMS mark (`docs/brand/mark-light.svg` / `mark-dark.svg`, `viewBox 0 0 64 64`): the domain frame, one mesh
 * refinement (the cross lines inside it) and the solution curve through three nodes.
 *
 * Inline, so it follows the light/dark switch from the theme tokens (`--accent` for the frame and the nodes,
 * `--logo-curve` for the curve, both in `styles.css`) instead of shipping a second asset. It is decorative: the
 * product name is always written beside it, so it is hidden from assistive technology and has no text of its own.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg
      data-testid="logo"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 64 64"
      className={className}
    >
      <rect
        data-part="frame"
        className="stroke-accent"
        x="6"
        y="6"
        width="52"
        height="52"
        fill="none"
        strokeWidth="4.3"
      />
      <path
        data-part="mesh"
        className="stroke-accent"
        d="M6 34H58 M32 6V27"
        fill="none"
        strokeWidth="2.8"
      />
      <path
        data-part="curve"
        className="stroke-logo-curve"
        d="M 6 42 C 20 42 27 25 39 25 C 48 25 50 39 58 42"
        fill="none"
        strokeWidth="3.2"
      />
      <circle data-part="node" className="fill-accent" cx="24" cy="34.05" r="3" />
      <circle data-part="node" className="fill-accent" cx="39" cy="25" r="3" />
      <circle data-part="node" className="fill-accent" cx="49.8" cy="34.1" r="3" />
    </svg>
  );
}
