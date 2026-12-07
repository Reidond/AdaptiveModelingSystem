// Loads the Cloudflare Web Analytics beacon, and only on the production host (`data-host` of this script's tag in
// index.html): `cf dev`, `vite preview` and CI never contact Cloudflare. The tag it adds is the zone's manual
// "JS Snippet" (docs/PRODUCTION.md). A separate same-origin file, not an inline <script>, because the
// Content-Security-Policy forbids inline script (see worker/lib/security-headers.ts).
(() => {
  const { host, token } = document.currentScript?.dataset ?? {};
  if (!host || !token || location.hostname !== host) return;
  // A browser driven by automation is not a visitor: the test runs against production are not measured. Their
  // browser also sends `x-ams-bypass` with every request, which the beacon's cross-origin preflight refuses.
  if (navigator.webdriver) return;
  const beacon = document.createElement("script");
  beacon.type = "module";
  beacon.src = "https://static.cloudflareinsights.com/beacon.min.js";
  // A module script has no `document.currentScript`: the beacon finds its own tag by this attribute.
  beacon.dataset.cfBeacon = JSON.stringify({ token });
  document.head.append(beacon);
})();
