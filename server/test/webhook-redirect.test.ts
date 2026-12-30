import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { postWebhook, setWebhookFetchForTests } from "../src/webhook-target.js";

afterEach(() => {
  setWebhookFetchForTests(null);
});

test("webhook delivery asks fetch for a Workers-safe redirect mode and still refuses redirects", async () => {
  const source = readFileSync(new URL("../src/webhook-target.ts", import.meta.url), "utf8");
  assert.match(source, /redirect: "manual"/);
  assert.equal(/fetchImpl\([\s\S]*redirect: "error"/.test(source), false);

  let seen: string | undefined;
  setWebhookFetchForTests(async (_url, init) => {
    seen = init?.redirect;
    return new Response(null, { status: 302, headers: { location: "https://example.com/elsewhere" } });
  });
  await assert.rejects(
    () => postWebhook("https://hooks.example.com/routine", "{}", { "content-type": "application/json" }),
    /redirects are not allowed/,
  );
  assert.equal(seen, "manual");
});

test("a successful webhook response is returned when fetch uses manual redirects", async () => {
  setWebhookFetchForTests(async (_url, init) => {
    assert.equal(init?.redirect, "manual");
    return new Response("accepted", { status: 202 });
  });
  const response = await postWebhook("https://hooks.example.com/routine", "{}", { "content-type": "application/json" });
  assert.equal(response.status, 202);
});
