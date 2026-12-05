# Production — deploy, WAF challenge, running tests against it

Production is one Worker `ams` on the custom domain **<https://ams.sands.red>** (workers.dev and preview URLs are off),
D1 `ams-production`, R2 `ams-production`. Only the coordinator deploys (`cf deploy`; CI runs `pnpm deploy:dry-run`,
which needs no credentials). The admin secret `ADMIN_TOKEN` is set at deploy time ([`ML.md`](ML.md)).

## Cloudflare WAF Managed Challenge (zone rules, not in the repo)

All of `ams.sands.red` sits behind a Managed Challenge. It is a **zone** configuration, made in the Cloudflare
dashboard / API by the owner; nothing in this repository configures or contains it. Two custom rules, **in this order**
(custom rules run top to bottom; the first rule's *skip* ends the evaluation of the others):

| # | Expression | Action |
|---|---|---|
| 1 | `http.host eq "ams.sands.red"` **and** the request header `x-ams-bypass` equals the bypass secret | **Skip** all remaining custom rules |
| 2 | `http.host eq "ams.sands.red"` | **Managed Challenge** |

A browser visitor solves the challenge once; the clearance (the `cf_clearance` cookie) lasts **30 minutes** (the
zone's "challenge passage"). Rule 1 exists for automation: the e2e suite, the integration tests and any script.

### The bypass secret

* It lives **only** in the Boat environment `ams-deploy`, as `AMS_WAF_BYPASS`, and in the value of rule 1 in the zone.
  It is never committed, never printed in CI logs, PR descriptions or notes, and never put in a URL.
* **Rotation.** (1) Generate a new value (`openssl rand -hex 24`). (2) In the zone, change rule 1 to accept the old
  *or* the new value (`… and (any(http.request.headers["x-ams-bypass"][*] eq "<old>") or any(…[*] eq "<new>"))`).
  (3) Set `AMS_WAF_BYPASS` to the new value in the Boat environment `ams-deploy` (`boat env`). (4) After the next
  successful production run, remove the old value from rule 1. Rotate whenever the value may have been exposed
  (for example, a trace or log that recorded request headers).
* **Clients without a browser must send the header** — `curl`, the Vitest integration tests, monitors, scripts:

  ```sh
  curl -s -H "x-ams-bypass: $AMS_WAF_BYPASS" https://ams.sands.red/api/health
  ```

  Without it they receive the challenge page (HTTP 403, `cf-mitigated: challenge`), not JSON.

### What the app does when the clearance expires

An open tab outlives its clearance. The next API call then gets a 403 HTML page with `cf-mitigated: challenge`. Every
client request goes through `guardedFetch` (`apps/web/src/lib/challenge.ts`: the API client and the run client, which
also posts the browser pool's results); on that header it **reloads the page**, which is how the visitor passes the
challenge again and lands back on the same URL. A Web Worker cannot reload the page; one that ever calls the network
uses `workerFetch` (`runtime/worker-fetch.ts`), which asks the pool, which asks the page (today no worker calls the
network). The run's WebSocket gives the page no response headers, so after a failed connect or an abnormal close the
run client probes `GET /api/health` and applies the same rule.

**Loop guard:** at most one automatic reload per minute (`sessionStorage` key `ams.challenge.reloadAt`). A second
challenge inside the window rejects the call with a `ChallengeError` and shows the localized error "reload the page
manually" (toast + the error state of the page). If `sessionStorage` is unavailable the page never reloads by itself.

## Cloudflare Web Analytics (zone setting, not in the repo)

Page views, visits, referrers and Core Web Vitals of `ams.sands.red` are collected by Cloudflare Web Analytics: no
cookies, no cross-site tracking, nothing stored by the Worker. Like the WAF rules it is a **zone** setting the owner
makes in the dashboard: *Web Analytics → Add a site → `ams.sands.red`*, with the default **automatic setup**. The zone
then injects the beacon into every HTML response at the edge:

```html
<script defer src="https://static.cloudflareinsights.com/beacon.min.js/v…" data-cf-beacon='{"token":"…"}'></script>
```

Nothing in this repository contains the snippet or the site token, so `cf dev`, `vite preview` and CI send no beacons.
What the repository does:

* the page CSP allows the script (`script-src … https://static.cloudflareinsights.com`,
  `apps/web/worker/lib/security-headers.ts`). The beacon posts to `https://ams.sands.red/cdn-cgi/rum`, which
  `connect-src 'self'` already covers. Switching the site to the **manual JS snippet** would also need
  `connect-src https://cloudflareinsights.com` and the snippet in `index.html`: keep the automatic setup;
* the app is a SPA: the beacon follows route changes through the History API by itself, no code in the app.

The edge cannot inject into a response with `Cache-Control: no-transform`; the Worker sets no such header on documents.
Test runs against production load the beacon too (`e2e/security.spec.ts` checks that it raises no CSP violation), so
their page views are counted.

## Running the tests against production

`AMS_WAF_BYPASS` set ⇒ every request of the Playwright suite (browser contexts and the `request` fixture; traces are
switched off because they record request headers) and of the Vitest integration tests (HTTP and WebSocket handshakes)
carries `x-ams-bypass`. Unset (locally, in CI) nothing changes. The value is never logged.

```sh
# in the deploy sandbox (the Boat environment ams-deploy provides AMS_WAF_BYPASS)
E2E_BASE_URL=https://ams.sands.red pnpm e2e:smoke    # light, safe on production
E2E_BASE_URL=https://ams.sands.red pnpm e2e          # everything that is safe there (see README)
```

From a machine without the secret, production answers every request with the challenge: the suite cannot run there.
