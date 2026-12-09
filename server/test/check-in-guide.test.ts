import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_IN_EVERY, CHECK_IN_GUIDES, checkInSamplePrompt, firstCheckInDone, guideForConnector, hasCheckedIn, ownsConnectedAgent } from "../../shared/check-in-guide.js";

const claude = {
  owner_user_id: "jordan",
  created_by: "jordan",
  is_active: true,
  oauth_client_id: "https://claude.ai",
  has_api_key: false,
  last_seen_at: "2026-12-09T12:00:00.000Z",
  last_check_in_at: "2026-12-09T12:00:00.000Z",
};

test("the first check-in step completes from the first list_my_tasks visit", () => {
  assert.equal(hasCheckedIn({ last_check_in_at: null }), false);
  assert.equal(hasCheckedIn({ last_check_in_at: "" }), false);
  assert.equal(firstCheckInDone([{ last_check_in_at: null }, { last_check_in_at: null }]), false);
  assert.equal(firstCheckInDone([{ last_check_in_at: null }, { last_check_in_at: "2026-12-09T12:00:00.000Z" }]), true);
});

test("set up check-in is only offered to the person who connected an active assistant", () => {
  assert.equal(ownsConnectedAgent(claude, "jordan"), true);
  assert.equal(ownsConnectedAgent(claude, "sam"), false);
  assert.equal(ownsConnectedAgent(claude, null), false);
  assert.equal(ownsConnectedAgent({ ...claude, is_active: false }, "jordan"), false);
  assert.equal(ownsConnectedAgent({ ...claude, oauth_client_id: null, has_api_key: false, last_seen_at: null, last_check_in_at: null }, "jordan"), false);
  assert.equal(ownsConnectedAgent({ ...claude, oauth_client_id: null, has_api_key: true, last_seen_at: null, last_check_in_at: null }, "jordan"), true);
  assert.equal(ownsConnectedAgent({ owner_user_id: null, created_by: "jordan", is_active: true, has_api_key: true }, "jordan"), true);
});

test("each interface gets a short 1–2 hour prompt named for the assistant", () => {
  assert.deepEqual(CHECK_IN_GUIDES.map((guide) => guide.id), ["claude", "chatgpt", "cursor", "grok-bot", "other"]);
  for (const guide of CHECK_IN_GUIDES) {
    assert.equal(guide.steps.join(" ").includes(CHECK_IN_EVERY), true);
  }
  const prompt = checkInSamplePrompt("Claude");
  assert.match(prompt, /You are Claude/);
  assert.match(prompt, /every 1–2 hours/);
  assert.match(prompt, /list_my_tasks/);
  assert.match(prompt, /complete_task/);
  assert.match(prompt, /release_task/);
  assert.equal(guideForConnector("claude"), "claude");
  assert.equal(guideForConnector("grok-bot"), "grok-bot");
  assert.equal(guideForConnector("grok"), "other");
  assert.equal(guideForConnector(null), "other");
});
