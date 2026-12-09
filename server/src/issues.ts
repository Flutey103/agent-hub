import { sniffImage } from "./avatar.js";
import { db, HubError } from "./db.js";
import { removeLoopObject, storeLoopObject } from "./loop-files.js";
import { requireMembership } from "./tenant.js";

export const ISSUE_TYPES = ["bug", "feature", "question", "other"] as const;
export const ISSUE_SEVERITIES = ["low", "medium", "high", "blocker"] as const;
export const ISSUE_HOUR_LIMIT = 10;
export const ISSUE_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export interface IssueInput {
  userId: string;
  workspaceId: string;
  title: string;
  description: string;
  type: string;
  severity: string;
  pageUrl: string;
  context: Record<string, unknown>;
  imageBase64?: string | null;
}

export interface IssueRow {
  id: string;
  created_at: string;
  title: string;
  type: string;
  severity: string;
  status: string;
  page_url: string;
  screenshot_path: string | null;
}

function cleanText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") throw new HubError(`${label} is required`, 400);
  const text = value.trim();
  if (!text) throw new HubError(`${label} is required`, 400);
  if (text.length > max) throw new HubError(`${label} must be ${max} characters or fewer`, 400);
  return text;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new HubError(`${label} must be ${allowed.join(", ")}`, 400);
  }
  return value as T;
}

function screenshotBytes(imageBase64: string): { bytes: Uint8Array; contentType: string; ext: string } {
  const trimmed = imageBase64.trim().replace(/^data:[^,]*,/i, "").replace(/\s/g, "");
  if (!trimmed || trimmed.length > Math.ceil((ISSUE_SCREENSHOT_MAX_BYTES * 4) / 3) + 16) {
    throw new HubError("Screenshot must be 5 MB or smaller", 413);
  }
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(Buffer.from(trimmed, "base64"));
  } catch {
    throw new HubError("Screenshot must be an image", 400);
  }
  if (bytes.byteLength < 1 || bytes.byteLength > ISSUE_SCREENSHOT_MAX_BYTES) {
    throw new HubError("Screenshot must be 5 MB or smaller", 413);
  }
  const contentType = sniffImage(bytes);
  if (!contentType || contentType === "image/x-icon" || !EXT[contentType]) {
    throw new HubError("Screenshot must be a PNG, JPEG, WebP, or GIF", 400);
  }
  return { bytes, contentType, ext: EXT[contentType] };
}

export async function createIssue(input: IssueInput): Promise<{ id: string }> {
  const title = cleanText(input.title, "Title", 120);
  const description = cleanText(input.description, "Description", 8000);
  const type = oneOf(input.type, ISSUE_TYPES, "Type");
  const severity = oneOf(input.severity, ISSUE_SEVERITIES, "Severity");
  const pageUrl = cleanText(input.pageUrl, "Page", 2000);
  if (!input.workspaceId) throw new HubError("Workspace is required", 400);
  await requireMembership(input.userId, input.workspaceId);

  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const recent = await db.from("issue_reports").select("id").eq("reporter_user_id", input.userId).gte("created_at", since);
  if (recent.error) throw new HubError(recent.error.message, 500);
  if ((recent.data ?? []).length >= ISSUE_HOUR_LIMIT) {
    throw new HubError("You can send 10 reports an hour. Try again later.", 429);
  }

  const image = input.imageBase64 ? screenshotBytes(input.imageBase64) : null;
  const id = crypto.randomUUID();
  const path = image ? `issues/${input.workspaceId}/${id}.${image.ext}` : null;
  const context = {
    ...(input.context && typeof input.context === "object" && !Array.isArray(input.context) ? input.context : {}),
    workspace_id: input.workspaceId,
    user_id: input.userId,
  };
  const packed = JSON.stringify(context);
  if (packed.length > 8000) throw new HubError("The extra context is too large", 400);

  if (image && path) await storeLoopObject(path, image.bytes, image.contentType);
  const inserted = await db.from("issue_reports").insert({
    id,
    created_at: new Date().toISOString(),
    reporter_user_id: input.userId,
    workspace_id: input.workspaceId,
    title,
    description,
    type,
    severity,
    page_url: pageUrl,
    context,
    screenshot_path: path,
    status: "new",
  }).select("id").single();
  if (inserted.error || !inserted.data) {
    if (path) await removeLoopObject(path).catch(() => {});
    throw new HubError(inserted.error?.message ?? "Could not save the report", 500);
  }
  return { id: (inserted.data as { id: string }).id };
}

export async function listMyIssues(userId: string, workspaceId: string): Promise<IssueRow[]> {
  await requireMembership(userId, workspaceId);
  const listed = await db
    .from("issue_reports")
    .select("id, created_at, title, type, severity, status, page_url, screenshot_path")
    .eq("reporter_user_id", userId)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as IssueRow[];
}
