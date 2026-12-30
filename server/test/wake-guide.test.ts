import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTOR_CARDS } from "../../shared/connectors.js";
import { chatgptPrefillUrl, chatgptWatchPrompt, claudeSchedulePrompt, grokBotRoutinePrompt, hubWorkInstructions } from "../../shared/wake-guide.js";

test("connection cards keep the guided labels and Claude stays on a schedule", () => {
  assert.equal(CONNECTOR_CARDS.find((card) => card.id === "chatgpt")?.action, "Connect my ChatGPT agent");
  assert.equal(CONNECTOR_CARDS.find((card) => card.id === "grok-bot")?.action, "Connect my Grok Bot agent");
  assert.match(CONNECTOR_CARDS.find((card) => card.id === "claude")?.steps.join(" ") ?? "", /does not get a wake-up/);
  assert.match(CONNECTOR_CARDS.find((card) => card.id === "chatgpt")?.steps.join(" ") ?? "", /Add custom MCP server/);
  assert.match(chatgptWatchPrompt("ChatGPT"), /list_my_tasks/);
  assert.match(grokBotRoutinePrompt("Grok Bot"), /webhook/);
  assert.match(claudeSchedulePrompt("Claude"), /every hour/);
  assert.match(claudeSchedulePrompt("Claude"), /Create a scheduled task/);
  assert.match(chatgptPrefillUrl("hello world"), /^https:\/\/chatgpt.com\/\?q=/);
});

test("wake prompts reuse the check-in work instructions", () => {
  const work = hubWorkInstructions();
  for (const phrase of [
    "list_accessible_workspaces",
    "pass that workspace slug",
    "previous output",
    "required knowledge",
    "put_loop_file",
    "put_loop_checklist",
    "human approval",
    "report_capabilities",
    "Never leave a task claimed",
    "your own tools",
  ]) {
    assert.match(work, new RegExp(phrase));
  }
  assert.equal(work.includes("Use only the Agent Hub tools"), false);
  for (const prompt of [chatgptWatchPrompt("ChatGPT"), claudeSchedulePrompt("Claude"), grokBotRoutinePrompt("Grok Bot")]) {
    assert.match(prompt, /list_accessible_workspaces/);
    assert.equal(prompt.includes("Use only the Agent Hub tools"), false);
    assert.equal(prompt.includes("every 1–2 hours"), false);
  }
});
