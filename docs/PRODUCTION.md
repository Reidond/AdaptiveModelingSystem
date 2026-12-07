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

## Cloudflare Web Analytics

Page views, visits, referrers and Core Web Vitals of `ams.sands.red` are collected by Cloudflare Web Analytics: no
cookies, no cross-site tracking, nothing stored by the Worker.

**In the Cloudflare account** (dashboard, *Web Analytics*): one site, registered for the zone `sands.red`, in the mode
**"Enable with JS Snippet installation"**. Keep that mode. The automatic setup ("Enable") injects the beacon into the
HTML of *every* proxied hostname of the zone, which today also means `admin.cue.sands.red`; limiting it to one
hostname takes a Web Analytics rule, and rules need the Pro plan (the zone is on Free).

**In the repository:** the site's JS snippet, added only on the production host.

* `apps/web/index.html` loads the same-origin `/analytics.js` (`apps/web/public/`) with `data-host="ams.sands.red"`
  and `data-token` (the site token of the snippet: public, it is in the HTML of every page that is measured).
* `/analytics.js` compares `location.hostname` with `data-host` and only then appends the snippet's tag,
  `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"…"}'>`.
  On any other host (`cf dev`, `vite preview`, CI) it does nothing: no request leaves for Cloudflare.
* It also does nothing in a browser driven by automation (`navigator.webdriver`), on any host: such a browser is
  not a visitor.
* The page CSP allows exactly that script and the endpoint the beacon reports to
  (`script-src … https://static.cloudflareinsights.com/beacon.min.js`, `connect-src … https://cloudflareinsights.com`;
  `apps/web/worker/lib/security-headers.ts`). The development policy allows neither.
* The app is a SPA: the beacon follows route changes through the History API by itself, no code in the app.

To move the site to another hostname or another Web Analytics site, change `data-host` / `data-token` in `index.html`.
Test runs against production are not measured: Playwright's browser reports `navigator.webdriver`, so the loader adds
no beacon. It could not load there anyway: that browser sends `x-ams-bypass` with every request (see below), the
beacon is a cross-origin module script, and its CORS preflight refuses the extra header, which the specs would see as
console errors. `e2e/security.spec.ts` checks both sides: no tag and no request to Cloudflare in the automated browser,
and, with `navigator.webdriver` reported as `false` and Cloudflare's hosts answered by the test itself, the tag and
the request for the beacon script on the production host only.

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
