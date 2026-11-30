import { z } from "zod";

/** Logos are smaller than other run files. 2 MB of base64 still fits the 5 MB API body. */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
/** Small enough to hand back inside a tool result. Larger files are fetched from the signed URL. */
export const LOGO_INLINE_BYTES = 256 * 1024;
export const LOGO_URL_SECONDS = 15 * 60;

export const LOGO_MEDIA_TYPES = ["image/svg+xml", "image/png", "image/webp", "image/jpeg"] as const;
export type LogoMediaType = (typeof LOGO_MEDIA_TYPES)[number];

export const LOGO_NAME_SUGGESTIONS = [
  "Primary",
  "Icon",
  "Wordmark",
  "Dark background",
  "Light background",
  "Social avatar",
  "Favicon",
] as const;

export const LOGO_PLACEHOLDERS = {
  name: "Primary",
  description: "Full wordmark for the website header.",
  use_instructions: "Use on marketing pages. Do not recolour, stretch, or add a shadow.",
  when_to_use: "Website header, proposals, and the first slide of a deck.",
  min_size: "24px tall on screen, 10mm in print",
  clear_space: "Leave clear space the height of the icon on every side.",
  allowed: "On white, off-white, or the brand dark background.",
  forbidden: "Do not place it on a photograph, rotate it, or change the colours.",
} as const;

const text = (max: number) => z.string().trim().max(max);

export const logoUsageSchema = z
  .object({
    when_to_use: text(500).optional(),
    min_size: text(120).optional(),
    clear_space: text(200).optional(),
    allowed: text(500).optional(),
    forbidden: text(500).optional(),
    background: z.enum(["light", "dark", "either"]).optional(),
    treatment: z.enum(["colour", "mono", "either"]).optional(),
  })
  .strict();

export type LogoUsage = z.infer<typeof logoUsageSchema>;

export interface LogoCatalogueItem {
  id: string;
  name: string;
  description: string;
  use_instructions: string;
  usage: LogoUsage;
  format: string;
  content_type: string;
  width: number | null;
  height: number | null;
  size_bytes: number;
  is_primary: boolean;
  sort_order: number;
}

export function logoFormat(contentType: string): string {
  if (contentType === "image/svg+xml") return "SVG";
  if (contentType === "image/png") return "PNG";
  if (contentType === "image/webp") return "WebP";
  if (contentType === "image/jpeg") return "JPG";
  return "Image";
}

export function parseLogoUsage(raw: unknown): LogoUsage {
  if (raw == null) return {};
  const parsed = logoUsageSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 6).map((issue) => `${issue.path.join(".") || "usage"}: ${issue.message}`).join("; ");
    throw new Error(`Use instructions are not valid. ${details}`);
  }
  const usage: LogoUsage = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (typeof value === "string" && !value.trim()) continue;
    (usage as Record<string, string>)[key] = value as string;
  }
  return usage;
}

export function taskNeedsLogos(input: { title?: string | null; brief?: string | null; systemKind?: string | null }): boolean {
  if (input.systemKind === "design_system_share") return true;
  return /\b(design|logo|logos|brand|branding|wordmark|favicon|front-?end|ui)\b/i.test(`${input.title ?? ""} ${input.brief ?? ""}`);
}

function fail(message: string): never {
  const error = new Error(message);
  (error as Error & { status?: number }).status = 400;
  throw error;
}

export function normalizeLogoType(mediaType: string): LogoMediaType {
  const value = mediaType.trim().toLowerCase();
  if (value === "image/jpg" || value === "image/jpeg") return "image/jpeg";
  if (value === "image/svg" || value === "image/svg+xml") return "image/svg+xml";
  if (value === "image/png" || value === "image/webp") return value;
  fail("Use an SVG, PNG, WebP, or JPG.");
}

export function sanitizeSvg(raw: string): string {
  const start = raw.search(/<svg[\s>]/i);
  if (start < 0) fail("That file is not an SVG.");
  let svg = raw.slice(start);
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<\/?(iframe|embed|object|link|meta)\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript\s*:/gi, "");
  if (!/<svg[\s>]/i.test(svg) || !/<\/svg>/i.test(svg)) fail("That file is not an SVG.");
  return svg;
}

export function readImageSize(contentType: string, bytes: Uint8Array): { width: number | null; height: number | null } {
  try {
    if (contentType === "image/png") return pngSize(bytes);
    if (contentType === "image/jpeg") return jpegSize(bytes);
    if (contentType === "image/webp") return webpSize(bytes);
    if (contentType === "image/svg+xml") return svgSize(new TextDecoder().decode(bytes.slice(0, 4000)));
  } catch {
    return { width: null, height: null };
  }
  return { width: null, height: null };
}

function pngSize(bytes: Uint8Array): { width: number | null; height: number | null } {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return { width: null, height: null };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegSize(bytes: Uint8Array): { width: number | null; height: number | null } {
  let index = 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (index + 8 < bytes.length) {
    if (bytes[index] !== 0xff) break;
    const marker = bytes[index + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      index += 2;
      continue;
    }
    const length = view.getUint16(index + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: view.getUint16(index + 5), width: view.getUint16(index + 7) };
    }
    index += 2 + length;
  }
  return { width: null, height: null };
}

function webpSize(bytes: Uint8Array): { width: number | null; height: number | null } {
  if (bytes.length < 30) return { width: null, height: null };
  const tag = new TextDecoder().decode(bytes.slice(12, 16));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag === "VP8X" && bytes.length >= 30) {
    const width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
    const height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
    return { width, height };
  }
  if (tag === "VP8 " && bytes.length >= 30) {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (tag === "VP8L" && bytes.length >= 25) {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return { width: null, height: null };
}

function svgSize(text: string): { width: number | null; height: number | null } {
  const width = Number(/^[\s\S]*?<svg[^>]*\swidth=["'](\d+(?:\.\d+)?)/i.exec(text)?.[1]);
  const height = Number(/^[\s\S]*?<svg[^>]*\sheight=["'](\d+(?:\.\d+)?)/i.exec(text)?.[1]);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const box = /viewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/i.exec(text);
  if (!box) return { width: null, height: null };
  return { width: Math.round(Number(box[1])), height: Math.round(Number(box[2])) };
}

export function prepareLogoBytes(filename: string, mediaType: string, base64: string): { name: string; bytes: Uint8Array; contentType: LogoMediaType; width: number | null; height: number | null } {
  const name = filename.trim().replace(/\\/g, "/").split("/").pop()?.replace(/[^\w.\- ()]+/g, "") ?? "";
  if (!name || name.length > 120) fail("File name must be 1-120 characters.");
  const contentType = normalizeLogoType(mediaType);
  if (base64.length > Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 8) fail("Logos must be 2 MB or smaller.");
  let bytes: Uint8Array;
  try {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } catch {
    fail("File contents must be base64.");
  }
  if (bytes.byteLength < 1 || bytes.byteLength > LOGO_MAX_BYTES) fail("Logos must be 2 MB or smaller.");
  if (contentType === "image/svg+xml") {
    const svg = sanitizeSvg(new TextDecoder().decode(bytes));
    bytes = new TextEncoder().encode(svg);
    const size = readImageSize(contentType, bytes);
    return { name, bytes, contentType, ...size };
  }
  if (contentType === "image/png" && (bytes[0] !== 0x89 || bytes[1] !== 0x50)) fail("That file is not a PNG.");
  if (contentType === "image/jpeg" && (bytes[0] !== 0xff || bytes[1] !== 0xd8)) fail("That file is not a JPG.");
  if (contentType === "image/webp" && new TextDecoder().decode(bytes.slice(0, 4)) !== "RIFF") fail("That file is not a WebP.");
  const size = readImageSize(contentType, bytes);
  return { name, bytes, contentType, ...size };
}
