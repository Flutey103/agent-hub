export const AGENT_ICON_KEYS = [
  "claude",
  "chatgpt",
  "grok",
  "cursor",
  "gemini",
  "copilot",
  "perplexity",
  "mistral",
  "deepseek",
  "generic",
] as const

export type AgentIconKey = (typeof AGENT_ICON_KEYS)[number]

const RULES: { key: AgentIconKey; test: RegExp }[] = [
  { key: "claude", test: /claude|anthropic/ },
  { key: "chatgpt", test: /chat\s?gpt|\bopenai\b/ },
  { key: "grok", test: /grok|\bxai\b|x\.ai/ },
  { key: "cursor", test: /cursor/ },
  { key: "gemini", test: /gemini|generativelanguage/ },
  { key: "copilot", test: /copilot/ },
  { key: "perplexity", test: /perplexity/ },
  { key: "mistral", test: /mistral|le\s?chat/ },
  { key: "deepseek", test: /deep\s?seek/ },
]

export interface AgentIconHints {
  name?: string | null
  clientName?: string | null
  mcpClientName?: string | null
  clientUri?: string | null
  clientId?: string | null
  redirectUris?: string[] | null
  websiteUrl?: string | null
  connectionKey?: string | null
  provider?: string | null
}

export function isAgentIconKey(value: string | null | undefined): value is AgentIconKey {
  return AGENT_ICON_KEYS.includes(value as AgentIconKey)
}

/** Bumps when the bundled SVG files change, so browsers do not keep the previous drawing. */
export const ICON_ASSET_VERSION = "2"

export function defaultIconPath(key: AgentIconKey): string {
  return `/agent-icons/${key}.svg`
}

export function iconAssetUrl(path: string): string {
  if (!path.startsWith("/agent-icons/")) return path
  const bare = path.split("?")[0]
  return `${bare}?v=${ICON_ASSET_VERSION}`
}

/** Case-insensitive match against the name, OAuth client, redirect, and MCP clientInfo.name. */
export function resolveAgentIcon(input: AgentIconHints): AgentIconKey {
  const provider = input.provider?.trim().toLowerCase()
  if (provider === "anthropic") return "claude"
  if (provider === "openai") return "chatgpt"
  if (provider === "xai") return "grok"
  const haystack = [
    input.name,
    input.clientName,
    input.mcpClientName,
    input.clientUri,
    input.clientId,
    input.websiteUrl,
    input.connectionKey,
    ...(input.redirectUris ?? []),
  ]
    .filter((part) => part && part.trim())
    .join(" ")
    .toLowerCase()
  for (const rule of RULES) {
    if (rule.test.test(haystack)) return rule.key
  }
  return "generic"
}

export function shownAvatarUrl(input: AgentIconHints & {
  avatar_url?: string | null
  avatar_source?: string | null
  icon_key?: string | null
}): string {
  if (input.avatar_source === "upload" && input.avatar_url) return input.avatar_url
  if (input.avatar_url?.startsWith("/agent-icons/")) return iconAssetUrl(input.avatar_url)
  if (input.avatar_url?.startsWith("http://") || input.avatar_url?.startsWith("https://")) return input.avatar_url
  if (input.avatar_url?.startsWith("/api/agents/") && input.avatar_source !== "fetch") return input.avatar_url
  const key = isAgentIconKey(input.icon_key) ? input.icon_key : resolveAgentIcon(input)
  return iconAssetUrl(defaultIconPath(key))
}
