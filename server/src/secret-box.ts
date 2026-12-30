import { env } from "./env.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToB64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function wrappingKey(): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256", encoder.encode(`agent-hub-wake:${env.supabaseServiceRoleKey}`));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Encrypt a webhook or subscription secret. The plaintext never belongs in logs or API responses. */
export async function encryptSecret(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await wrappingKey();
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plain)));
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return `v1.${bytesToB64(packed)}`;
}

export async function decryptSecret(packed: string): Promise<string> {
  if (!packed.startsWith("v1.")) throw new Error("Unknown secret encoding");
  const raw = b64ToBytes(packed.slice(3));
  if (raw.length < 13) throw new Error("Secret payload is truncated");
  const iv = raw.slice(0, 12);
  const cipher = raw.slice(12);
  const key = await wrappingKey();
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  return decoder.decode(plain);
}
