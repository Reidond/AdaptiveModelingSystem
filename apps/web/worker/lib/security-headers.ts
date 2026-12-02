/**
 * Security headers for every response of the Worker: the API (`/api/*`) and the SPA (static assets are
 * served through this Worker too — `runWorkerFirst: true` in `cloudflare.config.ts` — so one place sets them).
 *
 * The page CSP is strict: no inline script, no `eval`, no third-party origin. What the app needs:
 *  - `script-src 'self'` — the Vite bundle, the theme bootstrap (`/theme-init.js`) and ECharts (bundled);
 *  - `worker-src 'self'` — the Web Worker pool and the chart/profile workers are same-origin module scripts;
 *  - `connect-src 'self'` — `fetch` and the run WebSocket (same origin; `'self'` covers `ws:`/`wss:` of the same host);
 *  - `img-src 'self' data:` — the favicon; ECharts renders SVG/canvas (canvas `toDataURL` for exports only);
 *  - `style-src 'self'` — the Tailwind stylesheet. The UI SDK injects `<style>` elements unless the page carries
 *    `<meta property="csp-nonce" nonce="">` (see `index.html`): then it adopts constructed stylesheets, which no
 *    policy blocks. `style-src-attr 'unsafe-inline'` only allows `style="…"` *attributes* (ECharts' SVG text and
 *    tooltips use them; they cannot run script) — `<style>` elements stay forbidden;
 *  - no `eval`: Zod's JIT probe (`new Function`) is switched off in `main.tsx` (`jitless`).
 * Under `cf dev` (Vite) the policy additionally allows what the dev server injects (inline HMR preamble, `ws:`).
 */
import type { Context, Next } from "hono";

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'report-sample'",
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

/** Documents and SVG images can run script when navigated to; other assets (JS, CSS, JSON) get no CSP. */
const needsCsp = (contentType: string): boolean =>
  contentType.startsWith("text/html") || contentType.startsWith("image/svg+xml");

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
  } else if (needsCsp(type)) {
    out.headers.set("Content-Security-Policy", pageCsp(c.env.MODE === "development"));
  }
  c.res = out;
}
