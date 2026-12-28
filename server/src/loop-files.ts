/**
 * Loop run files live in the private Supabase Storage bucket `loop-files`.
 * The browser never receives the service key. It gets a short-lived signed URL.
 */
import mammoth from "mammoth";
import { parseCsv } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";

export const LOOP_FILE_BUCKET = "loop-files";
export const LOOP_FILE_MAX_BYTES = 8 * 1024 * 1024;
export const SIGNED_URL_SECONDS = 15 * 60;
export const TEXT_PREVIEW_LIMIT = 200_000;

export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const ALLOWED_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/pdf",
  DOCX_TYPE,
  "image/png",
  "image/jpeg",
  "image/webp",
]);

type StorageDouble = {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  sign(path: string): Promise<string>;
  signMany?(paths: string[]): Promise<(string | null)[]>;
  get?(path: string): Promise<Uint8Array | null>;
  remove?(path: string): Promise<void>;
};

let testStorage: StorageDouble | null = null;

/** Tests skip the network and keep bytes in memory. */
export function setLoopStorageForTests(storage: StorageDouble | null): void {
  testStorage = storage;
}

export function assertLoopFileInput(filename: string, mediaType: string, base64: string, columns?: string[]): { name: string; bytes: Uint8Array } {
  const name = filename.trim().replace(/\\/g, "/").split("/").pop()?.replace(/[^\w.\- ()]+/g, "") ?? "";
  if (!name || name.length > 120) throw new HubError("File name must be 1-120 characters", 400);
  if (!ALLOWED_TYPES.has(mediaType)) throw new HubError("That file type is not accepted", 400);
  if (base64.length > Math.ceil((LOOP_FILE_MAX_BYTES * 4) / 3) + 8) throw new HubError("Files must be 8 MB or smaller", 400);
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  } catch {
    throw new HubError("File contents must be base64", 400);
  }
  if (bytes.byteLength < 1 || bytes.byteLength > LOOP_FILE_MAX_BYTES) throw new HubError("Files must be 8 MB or smaller", 400);
  assertFileSignature(mediaType, bytes, columns);
  return { name, bytes };
}

export function assertFileSignature(mediaType: string, bytes: Uint8Array, columns?: string[]): void {
  if (mediaType === "application/pdf") {
    const head = new TextDecoder().decode(bytes.slice(0, 5));
    if (!head.startsWith("%PDF")) throw new HubError("That file is not a PDF.", 400);
  }
  if (mediaType === DOCX_TYPE) {
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    const marker = new TextDecoder().decode(bytes).includes("word/document.xml");
    if (!zip || !marker) throw new HubError("That file is not a Word document.", 400);
  }
  if (mediaType === "text/csv" && columns?.length) {
    const rows = parseCsv(new TextDecoder().decode(bytes));
    const header = rows[0] ?? [];
    if (header.length !== columns.length || header.some((cell, index) => cell !== columns[index])) {
      throw new HubError(`The CSV header must be ${columns.join(", ")}.`, 400);
    }
  }
}

export async function docxPreview(bytes: Uint8Array): Promise<string | null> {
  try {
    const extracted = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    const text = extracted.value.replace(/\u0000/g, "").trim();
    return text ? text.slice(0, TEXT_PREVIEW_LIMIT) : null;
  } catch {
    return null;
  }
}

export async function storeBucketObject(bucket: string, path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  if (testStorage) {
    await testStorage.put(path, bytes, contentType);
    return;
  }
  const { error } = await db.storage.from(bucket).upload(path, bytes, { contentType, upsert: false });
  if (error) throw new HubError(error.message, 500);
}

export async function storeLoopObject(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  await storeBucketObject(LOOP_FILE_BUCKET, path, bytes, contentType);
}

export function textPreview(contentType: string, bytes: Uint8Array): string | null {
  if (!(contentType.startsWith("text/") || contentType === "application/json")) return null;
  return new TextDecoder().decode(bytes).slice(0, TEXT_PREVIEW_LIMIT);
}

export async function readLoopObject(path: string): Promise<Uint8Array | null> {
  if (testStorage?.get) return testStorage.get(path);
  if (testStorage) return null;
  const downloaded = await db.storage.from(LOOP_FILE_BUCKET).download(path);
  if (downloaded.error || !downloaded.data) return null;
  return new Uint8Array(await downloaded.data.arrayBuffer());
}

export async function removeLoopObject(path: string): Promise<void> {
  if (testStorage?.remove) {
    await testStorage.remove(path);
    return;
  }
  if (testStorage) return;
  await db.storage.from(LOOP_FILE_BUCKET).remove([path]);
}

export async function signBucketObject(bucket: string, path: string): Promise<string> {
  if (testStorage) return testStorage.sign(path);
  const signed = await db.storage.from(bucket).createSignedUrl(path, SIGNED_URL_SECONDS);
  if (signed.error || !signed.data?.signedUrl) throw new HubError(signed.error?.message ?? "Could not sign the file", 500);
  return signed.data.signedUrl;
}

/** One storage subrequest for the whole bucket. Missing objects are omitted. */
export async function signBucketObjects(bucket: string, paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
  const signed = new Map<string, string>();
  if (!unique.length) return signed;
  if (testStorage) {
    if (testStorage.signMany) {
      const urls = await testStorage.signMany(unique);
      unique.forEach((path, index) => {
        const url = urls[index];
        if (url) signed.set(path, url);
      });
      return signed;
    }
    for (const path of unique) {
      try {
        signed.set(path, await testStorage.sign(path));
      } catch {
        // A missing test object should not fail the rest of the page.
      }
    }
    return signed;
  }
  const result = await db.storage.from(bucket).createSignedUrls(unique, SIGNED_URL_SECONDS);
  if (result.error) throw new HubError(result.error.message, 500);
  for (const row of result.data ?? []) {
    if (row.path && row.signedUrl && !row.error) signed.set(row.path, row.signedUrl);
  }
  return signed;
}

export async function signLoopObject(path: string): Promise<string> {
  return signBucketObject(LOOP_FILE_BUCKET, path);
}

export async function signLoopObjects(paths: string[]): Promise<Map<string, string>> {
  return signBucketObjects(LOOP_FILE_BUCKET, paths);
}

/** A URL the assistant can PUT raw image bytes to. The tool request itself stays small. */
export async function createLoopUploadUrl(path: string): Promise<{ uploadUrl: string; token: string }> {
  if (testStorage) return { uploadUrl: `https://upload.example/${path}`, token: "test-upload-token" };
  const bucket = db.storage.from(LOOP_FILE_BUCKET) as {
    createSignedUploadUrl(objectPath: string): Promise<{ data: { signedUrl?: string; token?: string } | null; error: { message: string } | null }>;
  };
  const created = await bucket.createSignedUploadUrl(path);
  if (created.error || !created.data?.signedUrl || !created.data.token) throw new HubError(created.error?.message ?? "Could not prepare the upload", 500);
  return { uploadUrl: created.data.signedUrl, token: created.data.token };
}
