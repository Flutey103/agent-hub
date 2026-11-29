export const CAPABILITY_SCHEMA_VERSION = 1;
export const CAPABILITY_PAYLOAD_MAX_BYTES = 256 * 1024;

export const CAPABILITY_PLATFORMS = ["Grok", "Claude", "ChatGPT", "Cursor", "custom"] as const;
export const CONNECTION_STATUSES = ["connected", "needs_auth", "error", "disabled"] as const;
export const SKILL_SOURCES = ["built-in", "user", "plugin"] as const;

export type CapabilityPlatform = (typeof CAPABILITY_PLATFORMS)[number];
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];
export type SkillSource = (typeof SKILL_SOURCES)[number];

export interface CapabilityConnection {
  name: string;
  provider: string;
  status: ConnectionStatus;
  scopes?: string[];
  tools_count?: number;
  notes?: string;
}

export interface CapabilitySkill {
  name: string;
  description: string;
  source: SkillSource;
}

export interface CapabilityTool {
  name: string;
  namespace: string;
  description?: string;
}

export interface CapabilityReport {
  schema_version: number;
  agent: { name: string; platform: CapabilityPlatform; model?: string };
  connections: CapabilityConnection[];
  skills: CapabilitySkill[];
  tools?: CapabilityTool[];
  limits?: string;
  notes?: string;
  reported_at: string;
}

export const SELF_TASKS = [
  {
    id: "system_capability_sync",
    title: "Sync capabilities",
    summary: "Ask this assistant for its connected apps, skills, and tools.",
  },
  {
    id: "system_health_check",
    title: "Health check",
    summary: "Ask this assistant to confirm it can reach the hub and reply with a short status.",
  },
] as const;

export type SelfTaskId = (typeof SELF_TASKS)[number]["id"];

export function capabilitySchemaText(): string {
  return JSON.stringify(
    {
      schema_version: CAPABILITY_SCHEMA_VERSION,
      agent: { name: "string", platform: "Grok | Claude | ChatGPT | Cursor | custom", model: "optional string" },
      connections: [{ name: "string", provider: "string", status: "connected | needs_auth | error | disabled", scopes: ["optional"], tools_count: "optional number", notes: "optional" }],
      skills: [{ name: "string", description: "string", source: "built-in | user | plugin" }],
      tools: [{ name: "string", namespace: "string", description: "optional" }],
      limits: "optional string",
      notes: "optional string",
      reported_at: "ISO-8601 timestamp",
    },
    null,
    2,
  );
}

export function capabilitySyncBrief(agentName: string): string {
  return [
    `List every app, skill, and tool ${agentName} can use right now.`,
    "Check each connection. Use needs_auth if the person must sign in again, error if it failed, and disabled if it is turned off.",
    "Reply by calling report_capabilities with this task_id and a JSON payload. That call stores the catalogue and marks this task done.",
    "Do not finish this task with complete_task unless report_capabilities is unavailable. If you do, the summary must be the same JSON object and nothing else.",
    "Payload:",
    capabilitySchemaText(),
  ].join("\n\n");
}

export function healthCheckBrief(agentName: string): string {
  return [
    `Confirm ${agentName} can read this task and reach the hub.`,
    "Call complete_task with a short summary: what you can reach, and anything that failed.",
    "Do not invent connections. This is only a health check.",
  ].join("\n\n");
}

export function briefForSelfTask(id: SelfTaskId, agentName: string): string {
  return id === "system_capability_sync" ? capabilitySyncBrief(agentName) : healthCheckBrief(agentName);
}
