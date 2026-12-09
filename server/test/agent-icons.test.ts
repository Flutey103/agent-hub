import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultIconPath, resolveAgentIcon, shownAvatarUrl } from "../../shared/agent-icons.js";

test("known clients map to a bundled icon, and anything else is generic", () => {
  assert.equal(resolveAgentIcon({ name: "Claude", provider: "anthropic" }), "claude");
  assert.equal(resolveAgentIcon({ clientName: "Claude Desktop", clientUri: "https://claude.ai" }), "claude");
  assert.equal(resolveAgentIcon({ mcpClientName: "Anthropic" }), "claude");
  assert.equal(resolveAgentIcon({ name: "ChatGPT", clientId: "https://chatgpt.com/oauth/client.json" }), "chatgpt");
  assert.equal(resolveAgentIcon({ provider: "openai", name: "Assistant" }), "chatgpt");
  assert.equal(resolveAgentIcon({ name: "Grok", connectionKey: "grok@grok.com" }), "grok");
  assert.equal(resolveAgentIcon({ clientName: "xAI", redirectUris: ["https://accounts.x.ai/callback"] }), "grok");
  assert.equal(resolveAgentIcon({ mcpClientName: "Cursor" }), "cursor");
  assert.equal(resolveAgentIcon({ name: "Gemini", clientUri: "https://gemini.google.com" }), "gemini");
  assert.equal(resolveAgentIcon({ clientName: "Microsoft Copilot" }), "copilot");
  assert.equal(resolveAgentIcon({ name: "Perplexity" }), "perplexity");
  assert.equal(resolveAgentIcon({ clientName: "Le Chat", websiteUrl: "https://chat.mistral.ai" }), "mistral");
  assert.equal(resolveAgentIcon({ name: "DeepSeek" }), "deepseek");
  assert.equal(resolveAgentIcon({ name: "Notes" }), "generic");
  assert.equal(defaultIconPath("claude"), "/agent-icons/claude.svg");
});

test("an upload overrides the default icon, and a reset path is the bundled mark", () => {
  assert.equal(
    shownAvatarUrl({ name: "Claude", avatar_source: "upload", avatar_url: "/api/agents/claude/avatar?v=1", provider: "anthropic" }),
    "/api/agents/claude/avatar?v=1",
  );
  assert.equal(
    shownAvatarUrl({ name: "Claude", avatar_source: "fetch", avatar_url: "data:image/svg+xml,letter", provider: "anthropic" }),
    "/agent-icons/claude.svg?v=2",
  );
  assert.equal(shownAvatarUrl({ name: "Notebook" }), "/agent-icons/generic.svg?v=2");
  assert.equal(shownAvatarUrl({ avatar_url: "/agent-icons/grok.svg" }), "/agent-icons/grok.svg?v=2");
});
