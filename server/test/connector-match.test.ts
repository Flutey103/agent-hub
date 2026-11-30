import assert from "node:assert/strict"
import { test } from "node:test"
import { connectorFor, groupConnectors, publicHost } from "../../shared/connectors.js"

test("hosts come from a connection key or a public url", () => {
  assert.equal(publicHost("claude@claude.ai"), "claude.ai")
  assert.equal(publicHost("https://www.chatgpt.com/apps"), "chatgpt.com")
  assert.equal(publicHost("https://api.grok.com/mcp"), "api.grok.com")
  assert.equal(connectorFor({ id: "sub", provider: "other", website_url: "https://api.grok.com/mcp" }), "grok")
  assert.equal(publicHost("not a url"), null)
  assert.equal(publicHost("http://localhost/mcp"), null)
})

test("a connector matches its host first, then its provider", () => {
  assert.equal(connectorFor({ id: "1", provider: "other", connection_key: "chatgpt@chatgpt.com" }), "chatgpt")
  assert.equal(connectorFor({ id: "2", provider: "anthropic" }), "claude")
  assert.equal(connectorFor({ id: "3", provider: "x.ai", website_url: "https://example.com" }), "grok")
  assert.equal(connectorFor({ id: "4", provider: "openai", client_uri: "https://claude.ai/docs" }), "claude")
  assert.equal(connectorFor({ id: "5", provider: "other", website_url: "https://notes.example" }), null)
})

test("Grok Bot stays off the grok.com card", () => {
  assert.equal(connectorFor({ id: "live", name: "Grok", provider: "other", website_url: "https://cursor.com" }), "grok-bot")
  assert.equal(connectorFor({ id: "named", name: "Grok Bot", provider: "xai" }), "grok-bot")
  assert.equal(connectorFor({ id: "key", provider: "other", connection_key: "cursorgrokbot@cursor.com" }), "grok-bot")
  assert.equal(connectorFor({ id: "snap", name: "Travel", provider: "other", website_url: "https://cursor.com", platform: "Grok" }), "grok-bot")
  assert.equal(connectorFor({ id: "site", name: "Grok Bot", provider: "other", website_url: "https://grok.com" }), "grok")
  assert.equal(connectorFor({ id: "cursor", name: "Cursor", provider: "other", website_url: "https://cursor.com" }), null)
})

test("groups keep every match, including a deactivated one, and leave the rest aside", () => {
  const groups = groupConnectors([
    { id: "a", name: "Claude", provider: "anthropic", is_active: true, last_seen_at: "2026-11-28T12:00:00.000Z" },
    { id: "b", name: "Old Claude", provider: "anthropic", is_active: false, last_seen_at: "2026-11-01T12:00:00.000Z" },
    { id: "c", name: "Grok", provider: "xai", connection_key: "grok@grok.com", is_active: true, last_seen_at: null },
    { id: "d", name: "Script", provider: "other", is_active: true },
  ])
  assert.deepEqual(groups.claude.map((agent) => agent.id), ["a", "b"])
  assert.equal(groups.claude[1].is_active, false)
  assert.deepEqual(groups.grok.map((agent) => agent.id), ["c"])
  assert.deepEqual(groups.chatgpt, [])
  assert.deepEqual(groups.other.map((agent) => agent.id), ["d"])
})
