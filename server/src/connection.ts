import { isPublicHttpsUrl } from "./avatar.js";

/**
 * Identity of one connector inside a workspace, for one person.
 * A dynamic client id changes every registration, so it is not the key.
 * The key is the normalized client name plus the public host the client
 * actually belongs to (client_uri, then website, then an https client id,
 * then a non-loopback redirect). Null when either part is missing, and
 * those approvals still insert a new row.
 */
export function connectionKey(input: {
  clientName: string;
  clientUri?: string | null;
  websiteUrl?: string | null;
  clientId?: string | null;
  redirectUris?: string[] | null;
}): string | null {
  const name = input.clientName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 80);
  if (!name) return null;
  const host =
    connectionHost(input.clientUri) ??
    connectionHost(input.websiteUrl) ??
    connectionHost(input.clientId) ??
    (input.redirectUris ?? []).map((uri) => connectionHost(uri)).find((item) => item) ??
    null;
  if (!host) return null;
  return `${name}@${host}`.slice(0, 200);
}

export function connectionHost(value: string | null | undefined): string | null {
  if (!value || !isPublicHttpsUrl(value)) return null;
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
    const bare = host.startsWith("www.") ? host.slice(4) : host;
    return bare || null;
  } catch {
    return null;
  }
}
