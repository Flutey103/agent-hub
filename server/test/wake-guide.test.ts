import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTOR_CARDS } from "../../shared/connectors.js";
import { chatgptPrefillUrl, chatgptWatchPrompt, claudeSchedulePrompt, grokBotRoutinePrompt } from "../../shared/wake-guide.js";

test("connection cards keep the guided labels and Claude stays on a schedule", () => {
  assert.equal(CONNECTOR_CARDS.find((card) => card.id === "chatgpt")?.action, "Connect my ChatGPT agent");
  assert.equal(CONNECTOR_CARDS.find((card) => card.id === "grok-bot")?.action, "Connect my Grok Bot agent");
  assert.match(CONNECTOR_CARDS.find((card) => card.id === "claude")?.steps.join(" ") ?? "", /does not receive events/);
  assert.match(chatgptWatchPrompt("ChatGPT"), /list_my_tasks/);
  assert.match(grokBotRoutinePrompt("Grok Bot"), /webhook/);
  assert.match(claudeSchedulePrompt("Claude"), /every 1–2 hours/);
  assert.match(chatgptPrefillUrl("hello world"), /^https:\/\/chatgpt.com\/\?q=/);
});
