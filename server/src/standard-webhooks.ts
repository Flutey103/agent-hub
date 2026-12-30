const encoder = new TextEncoder();

function bytesToB64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function decodeWebhookSecret(secret: string): Uint8Array {
  const trimmed = secret.trim();
  if (!trimmed.startsWith("whsec_")) throw new Error("Signing secret must start with whsec_");
  const raw = trimmed.slice("whsec_".length);
  let binary: string;
  try {
    binary = atob(raw);
  } catch {
    throw new Error("Signing secret is not valid base64");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (bytes.length < 24 || bytes.length > 64) throw new Error("Signing secret must decode to 24-64 bytes");
  return bytes;
}

export async function signStandardWebhook(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const keyBytes = decodeWebhookSecret(secret);
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = await crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestamp}.${body}`));
  return `v1,${bytesToB64(signed)}`;
}

export function timingSafeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function randomChallenge(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return bytesToB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${bytesToB64(bytes)}`;
}
