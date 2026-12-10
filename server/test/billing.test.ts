import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../src/app.js";
import { constructEventAsync, isAgentHubEvent, BILLING_NOT_CONFIGURED } from "../src/billing.js";
import { setDbForTests } from "../src/db.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const SECRET = "whsec_test_secret";
const KEY = "sk_test_billing";

function event(id: string, type: string, object: Record<string, unknown>) {
  return JSON.stringify({ id, type, data: { object } });
}

async function sign(payload: string, secret = SECRET): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const hex = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

function withBillingEnv() {
  const previous = {
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    STRIPE_PRICE_ID: process.env.STRIPE_PRICE_ID,
  };
  process.env.STRIPE_SECRET_KEY = KEY;
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  process.env.STRIPE_PRICE_ID = "price_test_agent_hub";
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

test("a bad Stripe signature is rejected and a foreign event is ignored", async () => {
  const payload = event("evt_foreign", "customer.subscription.updated", { id: "sub_story", status: "active", metadata: { app: "storylab", workspace_id: WS } });
  await assert.rejects(() => constructEventAsync(payload, "t=1,v1=deadbeef", SECRET), /Stripe signature/);
  assert.equal(isAgentHubEvent({ metadata: { app: "storylab" } }), false);
  assert.equal(isAgentHubEvent({ metadata: { app: "agent-hub" } }), true);

  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  const restore = withBillingEnv();
  try {
    const bad = await app.request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": await sign(payload, "wrong") },
      body: payload,
    });
    assert.equal(bad.status, 400);
    const ignored = await app.request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": await sign(payload) },
      body: payload,
    });
    assert.equal(ignored.status, 200);
    assert.equal(memory.rows("workspace_billing").length, 0);
  } finally {
    restore();
    setDbForTests(null);
  }
});

test("a tagged subscription updates billing once, and a member cannot open checkout", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  const restore = withBillingEnv();
  const original = globalThis.fetch;
  try {
    memory.rows("workspaces").push({ id: WS, name: "Northwind", slug: "northwind", archived_at: null, created_by: OWNER });
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: OWNER, role: "owner" }, { workspace_id: WS, user_id: MEMBER, role: "member" });
    const payload = event("evt_sub", "customer.subscription.updated", {
      id: "sub_hub",
      customer: "cus_hub",
      status: "active",
      cancel_at_period_end: false,
      current_period_end: 1_800_000_000,
      metadata: { app: "agent-hub", workspace_id: WS },
    });
    const signature = await sign(payload);
    const first = await app.request("http://localhost/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature }, body: payload });
    assert.equal(first.status, 200);
    const row = memory.rows("workspace_billing")[0];
    assert.equal(row?.plan, "pro");
    assert.equal(row?.status, "active");
    assert.equal(row?.stripe_subscription_id, "sub_hub");
    row!.status = "tampered";
    const again = await app.request("http://localhost/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signature }, body: payload });
    assert.equal(again.status, 200);
    const body = (await again.json()) as { duplicate?: boolean };
    assert.equal(body.duplicate, true);
    assert.equal(memory.rows("workspace_billing")[0]?.status, "tampered");

    const failed = event("evt_fail", "invoice.payment_failed", {
      customer: "cus_hub",
      subscription: "sub_hub",
      subscription_details: { metadata: { app: "agent-hub", workspace_id: WS } },
    });
    const failure = await app.request("http://localhost/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": await sign(failed) }, body: failed });
    assert.equal(failure.status, 200);
    assert.equal(memory.rows("workspace_billing")[0]?.status, "past_due");

    memory.setUser({ id: MEMBER, email: "sam@example.com" });
    const member = await app.request(`http://localhost/api/workspaces/${WS}/billing/checkout`, { method: "POST", headers: { authorization: "Bearer session" } });
    assert.equal(member.status, 403);

    delete process.env.STRIPE_SECRET_KEY;
    memory.setUser({ id: OWNER, email: "ada@example.com" });
    const unconfigured = await app.request(`http://localhost/api/workspaces/${WS}/billing`, { headers: { authorization: "Bearer session" } });
    assert.equal(unconfigured.status, 503);
    assert.equal(((await unconfigured.json()) as { error: string }).error, BILLING_NOT_CONFIGURED);
    process.env.STRIPE_SECRET_KEY = KEY;

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      assert.match(url, /checkout\/sessions$/);
      const form = decodeURIComponent(String(init?.body));
      assert.match(form, /metadata\[app\]=agent-hub/);
      assert.match(form, new RegExp(`client_reference_id=${WS}`));
      assert.match(form, /price_test_agent_hub/);
      assert.equal((init?.headers as Record<string, string>).authorization, `Bearer ${KEY}`);
      return new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test" }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const checkout = await app.request(`http://localhost/api/workspaces/${WS}/billing/checkout`, { method: "POST", headers: { authorization: "Bearer session" } });
    assert.equal(checkout.status, 200);
    assert.equal(((await checkout.json()) as { url: string }).url, "https://checkout.stripe.com/c/pay/cs_test");
  } finally {
    globalThis.fetch = original;
    restore();
    setDbForTests(null);
  }
});
