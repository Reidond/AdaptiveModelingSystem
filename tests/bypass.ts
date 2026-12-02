/**
 * The production zone sits behind a Cloudflare WAF Managed Challenge with a bypass rule: a request that carries
 * `x-ams-bypass: <secret>` skips it (docs/PRODUCTION.md). When `AMS_WAF_BYPASS` is set, every request the tests make
 * to the target (HTTP and WebSocket handshakes) carries that header. Unset (locally, in CI): nothing changes.
 * The value is never printed, logged or put into an error message.
 */
export const BYPASS_HEADER = "x-ams-bypass";

/** Wraps `fetch` and `WebSocket` of this process for requests to `baseUrl`. Returns whether it did anything. */
export function installBypass(baseUrl: string, secret: string | undefined): boolean {
  if (!secret) return false;
  const origin = new URL(baseUrl).origin;
  const wsOrigin = origin.replace(/^http/, "ws");
  const sameTarget = (url: string): boolean => {
    try {
      const u = new URL(url);
      return u.origin === origin || u.origin === wsOrigin;
    } catch {
      return false;
    }
  };

  const nativeFetch = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!sameTarget(url)) return nativeFetch(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set(BYPASS_HEADER, secret);
    return nativeFetch(input, { ...init, headers });
  }) as typeof fetch;

  const NativeWebSocket = globalThis.WebSocket;
  class BypassWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      // Node's (undici) WebSocket takes `{ protocols, headers }` as its second argument.
      const init = { ...(protocols ? { protocols } : {}), headers: { [BYPASS_HEADER]: secret } };
      super(url, sameTarget(String(url)) ? (init as never) : protocols);
    }
  }
  globalThis.WebSocket = BypassWebSocket as typeof WebSocket;
  return true;
}
