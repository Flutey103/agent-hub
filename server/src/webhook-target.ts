import { isPublicHttpsUrl } from "./avatar.js";

export type WebhookFetch = (input: string, init?: RequestInit) => Promise<Response>;

let fetchForTests: WebhookFetch | null = null;

export function setWebhookFetchForTests(next: WebhookFetch | null): void {
  fetchForTests = next;
}

export function assertPublicHttpsCallback(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Callback URL must be an absolute HTTPS URL");
  }
  if (parsed.protocol !== "https:") throw new Error("Callback URL must use HTTPS");
  if (parsed.username || parsed.password || parsed.hash) throw new Error("Callback URL must not contain credentials or a fragment");
  if (!isPublicHttpsUrl(parsed.href) && parsed.port && parsed.port !== "443") {
    throw new Error("Callback URL must be a public HTTPS URL");
  }
  if (!isPublicHttpsUrl(`${parsed.protocol}//${parsed.host}/`)) {
    throw new Error("Callback URL must be a public HTTPS URL");
  }
  return parsed;
}

/**
 * Outbound webhook POST. HTTPS only, public destinations, no redirects.
 * Workers already refuse private addresses when global_fetch_strictly_public is on.
 */
export async function postWebhook(url: string, body: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<Response> {
  assertPublicHttpsCallback(url);
  const fetchImpl = fetchForTests ?? fetch;
  // workerd rejects redirect: "error" unless fetch_redirect_error is enabled.
  // "manual" returns the redirect response so we can refuse it without following.
  const response = await fetchImpl(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
    headers,
    body,
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("Webhook redirects are not allowed");
  }
  return response;
}
