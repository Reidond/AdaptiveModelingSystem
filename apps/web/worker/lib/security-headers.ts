/**
 * Security headers for every response of the Worker: the API (`/api/*`) and the SPA (static assets are
 * served through this Worker too — `runWorkerFirst: true` in `cloudflare.config.ts` — so one place sets them).
 *
 * The page CSP is strict: no inline script, no `eval`, and one third-party origin (the analytics beacon). What the
 * app needs:
 *  - `script-src 'self'` — the Vite bundle, the theme bootstrap (`/theme-init.js`) and ECharts (bundled);
 *  - `script-src … https://static.cloudflareinsights.com` — the Cloudflare Web Analytics beacon. The zone injects its
 *    `<script src>` into the HTML at the edge (automatic setup, docs/PRODUCTION.md); nothing in the repo or under
 *    `cf dev` adds it. The whole host is allowed, not one path: the injected URL carries a version segment
 *    (`/beacon.min.js/v…`). The beacon reports to `/cdn-cgi/rum` of this origin, which `connect-src 'self'` covers;
 *  - `worker-src 'self'` — the Web Worker pool and the chart/profile workers are same-origin module scripts;
 *  - `connect-src 'self'` — `fetch` and the run WebSocket (same origin; `'self'` covers `ws:`/`wss:` of the same host);
 *  - `img-src 'self' data:` — the favicon; ECharts renders SVG/canvas (canvas `toDataURL` for exports only);
 *  - `style-src 'self'` — the Tailwind stylesheet. The UI SDK injects `<style>` elements unless the page carries
 *    `<meta property="csp-nonce" nonce="">` (see `index.html`): then it adopts constructed stylesheets, which no
 *    policy blocks. `style-src-attr 'unsafe-inline'` only allows `style="…"` *attributes* (ECharts' SVG text and
 *    tooltips use them; they cannot run script) — `<style>` elements stay forbidden;
 *  - no `eval`: Zod's JIT probe (`new Function`) is switched off in `main.tsx` (`jitless`).
 * Static SVGs (the favicon) get their own minimal policy, see `SVG_CSP`.
 * Under `cf dev` (Vite) the policy additionally allows what the dev server injects (inline HMR preamble, `ws:`).
 */
import type { Context, Next } from "hono";

/** Serves only Cloudflare's Web Analytics beacon script. */
const ANALYTICS_BEACON_ORIGIN = "https://static.cloudflareinsights.com";

const PAGE_CSP = [
  "default-src 'self'",
  `script-src 'self' ${ANALYTICS_BEACON_ORIGIN} 'report-sample'`,
  "style-src 'self' 'report-sample'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

/** What the Vite dev server needs on top: its inline React-refresh preamble, injected styles and the HMR socket. */
const DEV_RELAXATIONS: Record<string, string> = {
  "script-src": "'self' 'unsafe-inline' 'report-sample'",
  "style-src": "'self' 'unsafe-inline' 'report-sample'",
  "connect-src": "'self' ws: wss:",
};

/** The API serves JSON only: nothing it returns may load anything. */
const API_CSP = "default-src 'none'; frame-ancestors 'none'";

export function pageCsp(development: boolean): string {
  if (!development) return PAGE_CSP.join("; ");
  return PAGE_CSP.map((d) => {
    const name = d.split(" ", 1)[0] ?? "";
    const relaxed = DEV_RELAXATIONS[name];
    return relaxed ? `${name} ${relaxed}` : d;
  }).join("; ");
}

/**
 * A static SVG (the favicon) is a standalone document when opened directly, and it styles itself with an inline
 * `<style>` (its colours switch with `prefers-color-scheme`; presentation attributes cannot do that). The page CSP
 * would block that `<style>`, so these responses get their own, stricter policy: nothing may load, run or frame
 * this document, and only inline styles are allowed. Used as an image (a tab icon, `<img>`) a response's CSP is not
 * applied at all, and the page's `img-src 'self'` decides whether it loads.
 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

/** Documents and SVG images can run script when navigated to; other assets (JS, CSS, JSON) get no CSP. */
const cspFor = (contentType: string, development: boolean): string | null => {
  if (contentType.startsWith("text/html")) return pageCsp(development);
  if (contentType.startsWith("image/svg+xml")) return SVG_CSP;
  return null;
};

const PERMISSIONS_POLICY = [
  "accelerometer",
  "camera",
  "geolocation",
  "gyroscope",
  "magnetometer",
  "microphone",
  "payment",
  "usb",
]
  .map((f) => `${f}=()`)
  .join(", ");

/** Sets the headers on whatever the route (or the assets service) answered. */
export async function securityHeaders(c: Context<{ Bindings: Env }>, next: Next): Promise<void> {
  await next();
  const res = c.res;
  // A WebSocket upgrade (101) carries the socket itself: re-wrapping it would drop the socket.
  if (res.status === 101 || (res as Response & { webSocket?: unknown }).webSocket) return;
  // Responses of the assets service (and of `fetch`) have immutable headers: copy before editing.
  const out = new Response(res.body, res);
  const type = out.headers.get("content-type") ?? "";
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  out.headers.set("Permissions-Policy", PERMISSIONS_POLICY);
  if (new URL(c.req.url).pathname.startsWith("/api/")) {
    out.headers.set("Content-Security-Policy", API_CSP);
  } else {
    const csp = cspFor(type, c.env.MODE === "development");
    if (csp) out.headers.set("Content-Security-Policy", csp);
  }
  c.res = out;
}
