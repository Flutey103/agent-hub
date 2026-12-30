/**
 * Which setup card an agent belongs on.
 * A grok.com or x.ai host is Grok. Grok Bot is separate: its connector is the
 * Cursor one (cursor.com, client name Cursor) or a name that says Grok Bot.
 * Otherwise a known host wins, then the provider.
 * claude.ai / anthropic, chatgpt.com / openai, grok.com / x.ai, Grok Bot.
 */

export type ConnectorId = "claude" | "chatgpt" | "grok" | "grok-bot"

export interface ConnectorMatch {
  id: string
  provider?: string | null
  connection_key?: string | null
  client_uri?: string | null
  website_url?: string | null
  oauth_client_id?: string | null
  is_active?: boolean
  last_seen_at?: string | null
  name?: string
  /** Platform from the latest capability snapshot, when the page has one. */
  platform?: string | null
}

const CONNECTORS: { id: ConnectorId; providers: string[]; hosts: string[] }[] = [
  { id: "claude", providers: ["anthropic"], hosts: ["claude.ai"] },
  { id: "chatgpt", providers: ["openai"], hosts: ["chatgpt.com"] },
  { id: "grok", providers: ["xai", "x.ai"], hosts: ["grok.com", "x.ai"] },
  { id: "grok-bot", providers: [], hosts: [] },
]

export const CONNECTOR_CARDS: { id: ConnectorId; name: string; action: string; steps: string[] }[] = [
  {
    id: "claude",
    name: "Claude",
    action: "Connect Claude",
    steps: ["Add a custom connector and paste the MCP URL.", "Sign in when asked.", "Ask Claude to create a scheduled task that runs every hour. Claude does not get a wake-up when work arrives."],
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    action: "Connect my ChatGPT agent",
    steps: ["In ChatGPT on the web, open Plugins, select +, then Add custom MCP server.", "Paste the MCP URL and create the plugin.", "Ask ChatGPT to watch for new Agent Hub tasks. If that chat cannot listen, use a scheduled task instead."],
  },
  {
    id: "grok",
    name: "Grok",
    action: "Connect Grok",
    steps: ["On grok.com, add the MCP URL as a custom connector.", "Approve the connector if the browser asks.", "A webhook is optional."],
  },
  {
    id: "grok-bot",
    name: "Grok Bot",
    action: "Connect my Grok Bot agent",
    steps: ["In Grok Bot, open Connect apps and add a custom connector with the MCP URL.", "Ask the Bot to create a routine that starts when a webhook arrives.", "Paste the routine URL and key so Agent Hub can wake it."],
  },
]

export function publicHost(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!trimmed.includes("://")) {
    const at = trimmed.lastIndexOf("@")
    if (at < 0) return null
    return normalizeHost(trimmed.slice(at + 1))
  }
  try {
    return normalizeHost(new URL(trimmed).hostname)
  } catch {
    return null
  }
}

function normalizeHost(host: string): string | null {
  const bare = host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "")
  if (!bare || bare === "localhost" || bare.endsWith(".localhost")) return null
  return bare
}

function hostMatches(host: string, target: string): boolean {
  return host === target || host.endsWith(`.${target}`)
}

function hostsOf(agent: ConnectorMatch): string[] {
  return [agent.connection_key, agent.client_uri, agent.website_url, agent.oauth_client_id]
    .map((value) => publicHost(value))
    .filter((host): host is string => Boolean(host))
}

function localPart(connectionKey: string | null | undefined): string {
  if (!connectionKey) return ""
  const at = connectionKey.lastIndexOf("@")
  return (at < 0 ? connectionKey : connectionKey.slice(0, at)).toLowerCase()
}

function onHost(hosts: string[], target: string): boolean {
  return hosts.some((host) => hostMatches(host, target))
}

/** Name, connection key, or reported platform that means the Grok Bot app. */
export function isGrokBot(agent: ConnectorMatch): boolean {
  const hosts = hostsOf(agent)
  if (onHost(hosts, "grok.com") || onHost(hosts, "x.ai")) return false
  const label = `${localPart(agent.connection_key)} ${agent.name ?? ""} ${agent.platform ?? ""}`
  if (/grok[\s-]*bot|grokbot|cursor[\s-]*grok/i.test(label)) return true
  const platform = (agent.platform ?? "").trim().toLowerCase()
  const onCursor = onHost(hosts, "cursor.com")
  if (onCursor && (platform === "grok" || /^grok\b/i.test(agent.name ?? ""))) return true
  const provider = (agent.provider ?? "").trim().toLowerCase()
  return platform === "grok" && (provider === "other" || provider === "")
}

export function connectorFor(agent: ConnectorMatch): ConnectorId | null {
  if (isGrokBot(agent)) return "grok-bot"
  const hosts = hostsOf(agent)
  const byHost = CONNECTORS.find((connector) => hosts.some((host) => connector.hosts.some((target) => hostMatches(host, target))))
  if (byHost) return byHost.id
  const provider = (agent.provider ?? "").trim().toLowerCase()
  if (!provider) return null
  return CONNECTORS.find((connector) => connector.providers.includes(provider))?.id ?? null
}

export function groupConnectors<T extends ConnectorMatch>(agents: T[]): Record<ConnectorId | "other", T[]> {
  const groups: Record<ConnectorId | "other", T[]> = { claude: [], chatgpt: [], grok: [], "grok-bot": [], other: [] }
  for (const agent of agents) {
    const id = connectorFor(agent)
    groups[id ?? "other"].push(agent)
  }
  for (const key of Object.keys(groups) as (ConnectorId | "other")[]) {
    groups[key].sort(byRecent)
  }
  return groups
}

function byRecent<T extends ConnectorMatch>(left: T, right: T): number {
  if (Boolean(left.is_active) !== Boolean(right.is_active)) return left.is_active ? -1 : 1
  const seen = String(right.last_seen_at ?? "").localeCompare(String(left.last_seen_at ?? ""))
  if (seen !== 0) return seen
  return String(left.name ?? "").localeCompare(String(right.name ?? ""))
}
