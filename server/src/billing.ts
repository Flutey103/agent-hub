import { db, HubError } from "./db.js";
import { env } from "./env.js";
import { requireWorkspaceAdmin } from "./tenant.js";

const APP = "agent-hub";
const TOLERANCE_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BILLING_NOT_CONFIGURED = "billing not configured";

export interface BillingView {
  configured: true;
  testMode: boolean;
  plan: "free" | "pro";
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canManage: boolean;
}

interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

export function billingReady(): boolean {
  return Boolean(env.stripeSecretKey && env.stripeWebhookSecret && env.stripePriceId);
}

function assertConfigured(): void {
  if (!billingReady()) throw new HubError(BILLING_NOT_CONFIGURED, 503);
}

function timingSafeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return diff === 0;
}

/** Stripe webhook signature, verified with Web Crypto HMAC-SHA256. */
export async function constructEventAsync(payload: string, header: string, secret: string): Promise<StripeEvent> {
  const fields = new Map<string, string[]>();
  for (const part of header.split(",")) {
    const split = part.indexOf("=");
    if (split < 1) continue;
    const key = part.slice(0, split).trim();
    const value = part.slice(split + 1).trim();
    fields.set(key, [...(fields.get(key) ?? []), value]);
  }
  const timestamp = fields.get("t")?.[0];
  const signatures = fields.get("v1") ?? [];
  if (!timestamp || signatures.length === 0) throw new HubError("Invalid Stripe signature", 400);
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) throw new HubError("Stripe signature expired", 400);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const hex = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (!signatures.some((signature) => timingSafeEqual(hex, signature))) throw new HubError("Invalid Stripe signature", 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new HubError("Invalid Stripe event", 400);
  }
  const event = parsed as Partial<StripeEvent>;
  if (!event || typeof event.id !== "string" || typeof event.type !== "string" || !event.data?.object) throw new HubError("Invalid Stripe event", 400);
  return event as StripeEvent;
}

function meta(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function appTag(value: unknown): boolean {
  return meta(value)?.app === APP;
}

export function isAgentHubEvent(object: Record<string, unknown>): boolean {
  if (appTag(object.metadata)) return true;
  const details = meta(object.subscription_details);
  if (appTag(details?.metadata)) return true;
  const parent = meta(object.parent);
  const parentDetails = meta(parent?.subscription_details);
  if (appTag(parentDetails?.metadata)) return true;
  const lines = meta(object.lines);
  const data = Array.isArray(lines?.data) ? lines.data : [];
  return data.some((line) => {
    const row = meta(line);
    return appTag(row?.metadata) || appTag(meta(row?.price)?.metadata);
  });
}

function textId(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function workspaceIdOf(object: Record<string, unknown>): string | null {
  const direct = textId(meta(object.metadata)?.workspace_id) ?? textId(object.client_reference_id);
  if (direct && UUID.test(direct)) return direct;
  const details = textId(meta(meta(object.subscription_details)?.metadata)?.workspace_id);
  if (details && UUID.test(details)) return details;
  const parent = textId(meta(meta(meta(object.parent)?.subscription_details)?.metadata)?.workspace_id);
  return parent && UUID.test(parent) ? parent : null;
}

function periodEnd(object: Record<string, unknown>): string | null {
  const direct = object.current_period_end;
  const items = meta(object.items);
  const first = Array.isArray(items?.data) ? meta(items.data[0]) : null;
  const unix = typeof direct === "number" ? direct : typeof first?.current_period_end === "number" ? first.current_period_end : null;
  if (!unix) return null;
  return new Date(unix * 1000).toISOString();
}

function planFor(status: string): "free" | "pro" {
  return status === "active" || status === "trialing" || status === "past_due" ? "pro" : "free";
}

async function saveBilling(workspaceId: string, patch: Record<string, unknown>): Promise<void> {
  const existing = await db.from("workspace_billing").select("workspace_id").eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const row = { ...patch, updated_at: new Date().toISOString() };
  const saved = existing.data
    ? await db.from("workspace_billing").update(row).eq("workspace_id", workspaceId)
    : await db.from("workspace_billing").insert({ workspace_id: workspaceId, ...row });
  if (saved.error) throw new HubError(saved.error.message, 500);
}

async function workspaceForSubscription(subscriptionId: string | null): Promise<string | null> {
  if (!subscriptionId) return null;
  const found = await db.from("workspace_billing").select("workspace_id").eq("stripe_subscription_id", subscriptionId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const id = (found.data as { workspace_id?: string } | null)?.workspace_id;
  return id ?? null;
}

async function applyEvent(event: StripeEvent): Promise<"applied" | "ignored"> {
  const object = event.data.object;
  if (!isAgentHubEvent(object)) return "ignored";
  if (event.type === "checkout.session.completed") {
    const workspaceId = workspaceIdOf(object);
    if (!workspaceId) return "ignored";
    const paid = object.payment_status === "paid";
    await saveBilling(workspaceId, {
      stripe_customer_id: textId(object.customer),
      stripe_subscription_id: textId(object.subscription),
      plan: paid ? "pro" : "free",
      status: paid ? "active" : "incomplete",
    });
    return "applied";
  }
  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const status = event.type === "customer.subscription.deleted" ? "canceled" : textId(object.status) ?? "none";
    const workspaceId = workspaceIdOf(object) ?? (await workspaceForSubscription(textId(object.id)));
    if (!workspaceId) return "ignored";
    await saveBilling(workspaceId, {
      stripe_customer_id: textId(object.customer),
      stripe_subscription_id: textId(object.id),
      plan: planFor(status),
      status,
      current_period_end: periodEnd(object),
      cancel_at_period_end: object.cancel_at_period_end === true,
    });
    return "applied";
  }
  if (event.type === "invoice.payment_failed") {
    const subscriptionId = textId(object.subscription);
    const workspaceId = workspaceIdOf(object) ?? (await workspaceForSubscription(subscriptionId));
    if (!workspaceId) return "ignored";
    await saveBilling(workspaceId, {
      stripe_customer_id: textId(object.customer),
      stripe_subscription_id: subscriptionId,
      plan: "pro",
      status: "past_due",
    });
    return "applied";
  }
  return "ignored";
}

export async function receiveStripeWebhook(payload: string, signature: string | undefined): Promise<{ duplicate?: boolean; ignored?: boolean }> {
  assertConfigured();
  if (!signature) throw new HubError("Invalid Stripe signature", 400);
  const event = await constructEventAsync(payload, signature, env.stripeWebhookSecret);
  const prior = await db.from("stripe_events").select("event_id").eq("event_id", event.id).maybeSingle();
  if (prior.error) throw new HubError(prior.error.message, 500);
  if (prior.data) return { duplicate: true };
  const outcome = await applyEvent(event);
  const stored = await db.from("stripe_events").insert({ event_id: event.id });
  if (stored.error) throw new HubError(stored.error.message, 500);
  return outcome === "ignored" ? { ignored: true } : {};
}

async function stripeForm(path: string, body: URLSearchParams): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.stripeSecretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = (await response.json().catch(() => ({}))) as { url?: string; error?: { message?: string } };
  if (!response.ok) throw new HubError(payload.error?.message || "Stripe request failed", 502);
  return payload;
}

export async function billingView(userId: string, workspaceId: string): Promise<BillingView> {
  assertConfigured();
  await requireWorkspaceAdmin(userId, workspaceId);
  const found = await db.from("workspace_billing").select("plan, status, current_period_end, cancel_at_period_end, stripe_customer_id").eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = (found.data ?? {}) as { plan?: string; status?: string; current_period_end?: string | null; cancel_at_period_end?: boolean; stripe_customer_id?: string | null };
  return {
    configured: true,
    testMode: env.stripeSecretKey.startsWith("sk_test_"),
    plan: row.plan === "pro" ? "pro" : "free",
    status: row.status || "none",
    currentPeriodEnd: row.current_period_end ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    canManage: Boolean(row.stripe_customer_id),
  };
}

export async function startCheckout(userId: string, workspaceId: string): Promise<{ url: string }> {
  assertConfigured();
  await requireWorkspaceAdmin(userId, workspaceId);
  const existing = await db.from("workspace_billing").select("stripe_customer_id").eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const customer = (existing.data as { stripe_customer_id?: string | null } | null)?.stripe_customer_id;
  const origin = env.publicUrl;
  const params = new URLSearchParams({
    mode: "subscription",
    success_url: `${origin}/settings?billing=success`,
    cancel_url: `${origin}/settings?billing=cancel`,
    client_reference_id: workspaceId,
    "line_items[0][price]": env.stripePriceId,
    "line_items[0][quantity]": "1",
    "metadata[app]": APP,
    "metadata[workspace_id]": workspaceId,
    "subscription_data[metadata][app]": APP,
    "subscription_data[metadata][workspace_id]": workspaceId,
  });
  if (customer) params.set("customer", customer);
  const session = await stripeForm("checkout/sessions", params);
  if (typeof session.url !== "string" || !session.url) throw new HubError("Stripe did not return a checkout link", 502);
  return { url: session.url };
}

export async function startPortal(userId: string, workspaceId: string): Promise<{ url: string }> {
  assertConfigured();
  await requireWorkspaceAdmin(userId, workspaceId);
  const existing = await db.from("workspace_billing").select("stripe_customer_id").eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const customer = (existing.data as { stripe_customer_id?: string | null } | null)?.stripe_customer_id;
  if (!customer) throw new HubError("Subscribe before you can manage billing", 409);
  const session = await stripeForm("billing_portal/sessions", new URLSearchParams({ customer, return_url: `${env.publicUrl}/settings` }));
  if (typeof session.url !== "string" || !session.url) throw new HubError("Stripe did not return a billing portal link", 502);
  return { url: session.url };
}
