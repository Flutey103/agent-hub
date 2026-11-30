import { startOfLocalWeek } from "../../../shared/board-metrics"
import type { CapabilityReport } from "../../../shared/capability-report"
import { starterTokens, tokenDiff, type DesignTokens } from "../../../shared/design-tokens"
import type { ActivityRow, Agent, Artifact, BoardTask, Fact, HandoffNote, Loop, LoopRun, Member, Task, ToolCall } from "./types"

const minute = 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

export const demoUserId = "user-jordan"
export const demoEmail = "jordan@example.com"

function previewAvatar(label: string, background: string, foreground: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="${background}"/><text x="32" y="41" text-anchor="middle" font-family="Arial,sans-serif" font-size="26" font-weight="700" fill="${foreground}">${label}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export const demoWorkspaces = [
  { id: "ws-north", name: "Northwind Studio", slug: "northwind", role: "owner" as const },
  { id: "ws-field", name: "Field Notes", slug: "field-notes", role: "owner" as const },
]

export const demoMembers: Member[] = [
  { user_id: demoUserId, role: "owner" },
  { user_id: "user-sam", role: "member" },
]

export const demoAgents: Agent[] = [
  {
    id: "agent-claude",
    slug: "claude",
    name: "Claude",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["long-form-writing", "social-copy", "editing"],
    system_prompt: "Draft in the Northwind voice. Leave a handoff note another assistant can act on.",
    is_active: true,
    last_seen_at: ago(2 * 60 * minute),
    last_check_in_at: ago(2 * 60 * minute),
    check_in_kind: "daily",
    check_in_time: "09:00",
    check_in_timezone: "Europe/London",
    check_in_cron: "0 9 * * *",
    check_in_set_at: ago(30 * 24 * 60 * minute),
    workspace_id: "ws-north",
    has_api_key: false,
    oauth_client_id: "https://claude.ai",
    created_by: demoUserId,
    avatar_url: previewAvatar("C", "#d97757", "#fffaf7"),
    avatar_source: "fetch",
    client_uri: "https://claude.ai",
    website_url: "https://claude.ai",
    connection_key: "claude@claude.ai",
  },
  {
    id: "agent-grok",
    slug: "grok",
    name: "Grok",
    provider: "xai",
    model: null,
    mode: "connected",
    capabilities: ["web-research", "social-search", "tone-review"],
    system_prompt: null,
    is_active: true,
    last_seen_at: ago(3 * 60 * minute),
    last_check_in_at: ago(3 * 60 * minute),
    check_in_kind: "hourly",
    check_in_time: null,
    check_in_timezone: "Europe/London",
    check_in_cron: "0 * * * *",
    check_in_set_at: ago(30 * 24 * 60 * minute),
    workspace_id: "ws-north",
    has_api_key: false,
    oauth_client_id: "https://grok.com",
    created_by: demoUserId,
    avatar_url: previewAvatar("G", "#2563eb", "#f8fafc"),
    avatar_source: "fetch",
    client_uri: "https://grok.com",
    website_url: "https://grok.com",
    connection_key: "grok@grok.com",
  },
  {
    id: "agent-gpt",
    slug: "chatgpt",
    name: "ChatGPT",
    provider: "openai",
    model: null,
    mode: "connected",
    capabilities: ["editing", "tone-review"],
    system_prompt: null,
    is_active: true,
    last_seen_at: null,
    workspace_id: "ws-north",
    has_api_key: true,
    oauth_client_id: null,
    created_by: demoUserId,
    avatar_url: previewAvatar("AI", "#10a37f", "#f0fdf8"),
    avatar_source: "upload",
    website_url: "https://chatgpt.com",
    connection_key: "chatgpt@chatgpt.com",
    logo_uri: null,
  },
  {
    id: "agent-grok-bot",
    slug: "grok-bot",
    name: "Grok Bot (sample)",
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: ["web-research"],
    system_prompt: null,
    is_active: true,
    last_seen_at: ago(40 * minute),
    workspace_id: "ws-north",
    has_api_key: true,
    oauth_client_id: null,
    created_by: demoUserId,
    avatar_url: previewAvatar("GB", "#2563eb", "#f8fafc"),
    avatar_source: "fetch",
    website_url: "https://cursor.com",
    connection_key: null,
  },
  {
    id: "agent-notes",
    slug: "notes",
    name: "Notes (sample)",
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    last_seen_at: ago(26 * 60 * minute),
    workspace_id: "ws-north",
    has_api_key: true,
    oauth_client_id: null,
    created_by: demoUserId,
    avatar_url: previewAvatar("N", "#44403c", "#fafaf9"),
    avatar_source: "upload",
    website_url: "https://notes.example",
    connection_key: null,
  },
  {
    id: "agent-writer",
    slug: "writer",
    name: "Writer",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["long-form-writing"],
    system_prompt: null,
    is_active: false,
    last_seen_at: ago(5 * 24 * 60 * minute),
    workspace_id: "ws-north",
    has_api_key: true,
    oauth_client_id: null,
    created_by: demoUserId,
    avatar_url: previewAvatar("W", "#78716c", "#fafaf9"),
    avatar_source: "upload",
    connection_key: null,
  },
]

export const demoTasks: Task[] = [
  {
    id: "task-approve",
    title: "Approve the weekly briefing",
    brief: "Grok reviewed Claude's draft of the Monday briefing. Approve it to publish, or send it back with what to change.",
    acceptance_criteria: "The briefing matches the brand voice and the prices are current.",
    status: "awaiting_human",
    priority: 1,
    assignee_capability: null,
    assignee_agent_id: null,
    is_human: true,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 1,
    scheduled_for: null,
    due_at: null,
    parent_task_id: "task-draft",
    loop_run_id: "run-live",
    stage_index: 2,
    review_by_capability: null,
    input_artifact_ids: ["art-brief-2"],
    output_artifact_ids: [],
    result_summary: null,
    created_at: ago(50 * minute),
    updated_at: ago(6 * minute),
    completed_at: null,
  },
  {
    id: "task-question",
    title: "Which price should the launch post use?",
    brief: "Claude found two prices in the notes. Confirm whether the public price is $29 or the early-access price.",
    acceptance_criteria: null,
    status: "awaiting_human",
    priority: 2,
    assignee_capability: null,
    assignee_agent_id: null,
    is_human: true,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 0,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: null,
    stage_index: null,
    review_by_capability: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    result_summary: null,
    created_at: ago(2 * 60 * minute),
    updated_at: ago(20 * minute),
    completed_at: null,
  },
  {
    id: "task-draft",
    title: "Weekly briefing: draft",
    brief: "Draft the Monday briefing from the research notes.",
    acceptance_criteria: "A reader can act on it without opening the research.",
    status: "in_review",
    priority: 2,
    assignee_capability: "editing",
    assignee_agent_id: "agent-grok",
    is_human: false,
    claimed_by: "agent-grok",
    lease_expires_at: ago(-20 * minute),
    claim_count: 1,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: "run-live",
    stage_index: 1,
    review_by_capability: "tone-review",
    input_artifact_ids: ["art-voice-2"],
    output_artifact_ids: ["art-brief-2"],
    result_summary: null,
    created_at: ago(3 * 60 * minute),
    updated_at: ago(12 * minute),
    completed_at: null,
  },
  {
    id: "task-update",
    title: "Draft the client update",
    brief: "Write the Friday update for Northwind's retainer clients. Lead with what shipped.",
    acceptance_criteria: null,
    status: "claimed",
    priority: 2,
    assignee_capability: "long-form-writing",
    assignee_agent_id: "agent-claude",
    is_human: false,
    claimed_by: "agent-claude",
    lease_expires_at: ago(-25 * minute),
    claim_count: 1,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: null,
    stage_index: null,
    review_by_capability: null,
    input_artifact_ids: ["art-voice-2"],
    output_artifact_ids: [],
    result_summary: null,
    created_at: ago(80 * minute),
    updated_at: ago(8 * minute),
    completed_at: null,
  },
  {
    id: "task-queue",
    title: "Pull competitor notes",
    brief: "Find what similar operator tools published this week. Record sourced facts, not opinions.",
    acceptance_criteria: "Each fact has a source URL.",
    status: "queued",
    priority: 3,
    assignee_capability: "web-research",
    assignee_agent_id: null,
    is_human: false,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 0,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: null,
    stage_index: null,
    review_by_capability: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    result_summary: null,
    created_at: ago(5 * 60 * minute),
    updated_at: ago(5 * 60 * minute),
    completed_at: null,
  },
  {
    id: "task-done",
    title: "Monday research sweep",
    brief: "Scan the usual sources and record anything that changes this week's plan.",
    acceptance_criteria: null,
    status: "done",
    priority: 3,
    assignee_capability: "web-research",
    assignee_agent_id: "agent-grok",
    is_human: false,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 1,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    completed_by_agent_id: "agent-grok",
    loop_run_id: "run-done",
    stage_index: 0,
    review_by_capability: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    result_summary: null,
    created_at: ago(26 * 60 * minute),
    updated_at: ago(90 * minute),
    completed_at: ago(90 * minute),
  },
  {
    id: "task-failed",
    title: "Import the old catalog",
    brief: "The catalog file was empty. Ask a human before trying another source.",
    acceptance_criteria: null,
    status: "failed",
    priority: 4,
    assignee_capability: "web-research",
    assignee_agent_id: "agent-grok",
    is_human: false,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 2,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: null,
    stage_index: null,
    review_by_capability: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    result_summary: "Source file had no rows.",
    created_at: ago(2 * 24 * 60 * minute),
    updated_at: ago(6 * 60 * minute),
    completed_at: null,
  },
]

const sampleTokens = starterTokens()
const earlierTokens: DesignTokens = {
  ...sampleTokens,
  colors: { ...sampleTokens.colors, brand: sampleTokens.colors.brand.filter((token) => token.name !== "accent") },
  components: [],
}
const sampleLogo = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#1c1917"/><text x="32" y="40" text-anchor="middle" font-family="sans-serif" font-size="22" fill="#fafaf9">N</text></svg>`)

export const demoDesignSystems = [
  {
    id: "ds-north",
    name: "Northwind (sample)",
    slug: "northwind",
    is_default: true,
    updated_at: ago(2 * 60 * minute),
    latest: { id: "dsv-2", version: 2, schema_version: 1, payload: sampleTokens, source: "agent" as const, agent_id: "agent-claude", created_at: ago(2 * 60 * minute) },
    previous: { version: 1, payload: earlierTokens },
    diff: tokenDiff(earlierTokens, sampleTokens),
    assets: [{ id: "asset-logo", name: "Mark (sample)", kind: "logo", content_type: "image/svg+xml", url: sampleLogo }],
  },
]

export const demoArtifacts: Artifact[] = [
  {
    id: "art-voice-2",
    key: "brand-voice",
    version: 2,
    title: "Brand voice",
    kind: "markdown",
    content: "# Northwind voice\n\nShort sentences. Name the decision. Do not hype.\n\n## Prices\n\nSay the price once, then what it includes.\n",
    metadata: {},
    created_by_agent: "agent-claude",
    task_id: null,
    created_at: ago(4 * 24 * 60 * minute),
  },
  {
    id: "art-voice-1",
    key: "brand-voice",
    version: 1,
    title: "Brand voice",
    kind: "markdown",
    content: "# Northwind voice\n\nBe clear. Avoid hype.\n",
    metadata: {},
    created_by_agent: demoUserId,
    task_id: null,
    created_at: ago(10 * 24 * 60 * minute),
  },
  {
    id: "art-brief-2",
    key: "weekly-briefing",
    version: 1,
    title: "Weekly briefing",
    kind: "markdown",
    content: "# Monday briefing\n\nShip the approval inbox this week. Hold the catalog import until there is a real file.\n\nThe public price to mention is the early-access price, not a guess.\n",
    metadata: {},
    created_by_agent: "agent-claude",
    task_id: "task-draft",
    created_at: ago(40 * minute),
  },
]

export const demoFacts: Fact[] = [
  {
    id: "fact-1",
    statement: "Northwind publishes one briefing every Monday.",
    source_url: "https://example.com/northwind/cadence",
    confidence: 0.9,
    tags: ["cadence"],
    recorded_by: "agent-grok",
    task_id: "task-done",
    valid_until: null,
    created_at: ago(20 * 60 * minute),
  },
  {
    id: "fact-2",
    statement: "The catalog import failed because the source file had no rows.",
    source_url: null,
    confidence: 1,
    tags: ["catalog"],
    recorded_by: "agent-grok",
    task_id: "task-failed",
    valid_until: null,
    created_at: ago(6 * 60 * minute),
  },
]

export const demoNotes: HandoffNote[] = [
  {
    id: "note-1",
    task_id: "task-draft",
    agent_id: "agent-claude",
    summary: "Drafted the Monday briefing from the brand voice and last week's research. Flagged the price as something only Jordan knows.",
    decisions: ["Lead with the inbox, not the catalog."],
    open_questions: ["Which price should the launch post use?"],
    suggested_next: "Grok reviews tone, then Jordan approves.",
    created_at: ago(45 * minute),
  },
  {
    id: "note-2",
    task_id: "task-approve",
    agent_id: "agent-grok",
    summary: "Tone matches the voice guide. The price line is still a placeholder. Ready for you.",
    decisions: ["Do not invent a price."],
    open_questions: [],
    suggested_next: "Approve, or send it back with the price.",
    created_at: ago(6 * minute),
  },
]

function londonClock(daysAhead: number, hour: number, minuteOfHour: number): string {
  const guess = new Date(Date.now() + daysAhead * 24 * 60 * minute)
  const shown = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(guess)
  const [shownHour, shownMinute] = shown.split(":").map(Number)
  const delta = hour * 60 + minuteOfHour - (shownHour * 60 + shownMinute)
  return new Date(guess.getTime() + delta * minute).toISOString()
}

export const demoLoops: Loop[] = [
  {
    id: "loop-weekly",
    slug: "weekly-briefing",
    name: "Weekly briefing (sample)",
    description: "Sample loop. Claude researches, you approve, Grok publishes.",
    cron: "0 9 * * 1",
    next_run_at: londonClock(2, 9, 0),
    is_active: true,
    schedule_kind: "weekly",
    schedule_time: "09:00",
    schedule_days: [1],
    schedule_timezone: "Europe/London",
    stages: [
      { name: "Research", brief: "Collect what changed last week.", capability: "web-research" },
      { name: "Draft", brief: "Write the briefing in the Northwind voice.", capability: "long-form-writing" },
      { name: "Approve", brief: "Approve the briefing or send it back.", human: true },
    ],
  },
  {
    id: "loop-digest",
    slug: "morning-digest",
    name: "Morning digest (sample)",
    description: "Sample loop. Runs are allowed to stack. Three are queued.",
    overlap_policy: "stack",
    max_queued: 5,
    cron: "30 8 * * *",
    next_run_at: londonClock(1, 8, 30),
    is_active: true,
    schedule_kind: "daily",
    schedule_time: "08:30",
    schedule_timezone: "Europe/London",
    stages: [{ name: "Digest", brief: "Summarise overnight mail.", capability: "web-research" }],
  },
  {
    id: "loop-sweep",
    slug: "inbox-sweep",
    name: "Inbox sweep (sample)",
    description: "Sample loop. Hourly, and runs are allowed to stack. Claude only checks in once a day.",
    overlap_policy: "stack",
    max_queued: 5,
    cron: "0 * * * *",
    next_run_at: ago(20 * minute),
    is_active: true,
    schedule_kind: "hourly",
    schedule_timezone: "Europe/London",
    stages: [{ name: "Sweep", brief: "Clear the overnight queue.", capability: "editing" }],
  },
  {
    id: "loop-paused",
    slug: "catalog-retry",
    name: "Catalog retry (sample)",
    description: "Sample loop. Inactive until you turn it on.",
    cron: "0 9 * * *",
    next_run_at: londonClock(1, 9, 0),
    is_active: false,
    schedule_kind: "daily",
    schedule_time: "09:00",
    schedule_timezone: "Europe/London",
    stages: [
      { name: "Import", brief: "Import the catalog and stop if it is empty.", capability: "web-research" },
      { name: "Check", brief: "Confirm the import is usable.", human: true },
    ],
  },
]

export const demoLoopSteps = [
  {
    id: "step-research",
    loop_id: "loop-weekly",
    position: 0,
    kind: "agent" as const,
    title: "Research the week (sample)",
    instructions: "Sample step. Collect what changed and leave a short brief.",
    agent_id: "agent-claude",
  },
  {
    id: "step-approve",
    loop_id: "loop-weekly",
    position: 1,
    kind: "approval" as const,
    title: "Approve the briefing (sample)",
    instructions: "Sample approval. Read the brief and the attached file.",
    agent_id: null,
  },
  {
    id: "step-digest",
    loop_id: "loop-digest",
    position: 0,
    kind: "agent" as const,
    title: "Summarise overnight mail (sample)",
    instructions: "Sample step. One short note from overnight mail.",
    agent_id: "agent-claude",
  },
  {
    id: "step-sweep",
    loop_id: "loop-sweep",
    position: 0,
    kind: "agent" as const,
    title: "Sweep the queue (sample)",
    instructions: "Sample step. Clear anything still waiting.",
    agent_id: "agent-claude",
  },
  {
    id: "step-publish",
    loop_id: "loop-weekly",
    position: 2,
    kind: "agent" as const,
    title: "Publish the posts (sample)",
    instructions: "Sample step. Turn the approved brief into two short posts.",
    agent_id: "agent-grok",
  },
]

export const demoApprovals = [
  {
    id: "appr-sample",
    loop_id: "loop-weekly",
    loop_run_id: "run-live",
    loop_name: "Weekly briefing (sample)",
    step_position: 1,
    summary: "Sample approval request. Claude finished the weekly brief. The attached file is an example, not a real document.",
    status: "open" as const,
    response: null as string | null,
    agent_id: "agent-claude",
    created_at: ago(20 * minute),
    files: [
      { id: "file-md", name: "briefing-sample.md", content_type: "text/markdown" },
      { id: "file-pdf", name: "brief-sample.pdf", content_type: "application/pdf" },
      { id: "file-img", name: "sketch-sample.svg", content_type: "image/svg+xml" },
    ],
  },
]

export const sampleBrief = `# Weekly brief (sample)

This is sample markdown, not a real client brief.

The price to mention is the early-access price.

Ship the approval note this week.
`

export const sampleSketch =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#f4f1ea"/><text x="32" y="56" font-family="sans-serif" font-size="28" fill="#1c1917">Sample sketch</text><rect x="40" y="96" width="250" height="150" rx="12" fill="#d97757"/><text x="62" y="180" font-family="sans-serif" font-size="22" fill="#fffaf7">Week notes</text></svg>`,
  )

export const demoFileComments = [
  {
    id: "c-img",
    file_id: "file-img",
    parent_id: null as string | null,
    body: "Sample comment. The orange block is the title of the brief.",
    anchor: { type: "point" as const, x: 0.22, y: 0.46 },
    author: "Jordan (sample)",
    open: true,
  },
  {
    id: "c-img-reply",
    file_id: "file-img",
    parent_id: "c-img",
    body: "Sample reply. I can move it up.",
    anchor: { type: "reply" as const },
    author: "Claude (sample)",
    open: false,
  },
  {
    id: "c-md",
    file_id: "file-md",
    parent_id: null as string | null,
    body: "Sample comment. Use the early-access price in this line.",
    anchor: { type: "lines" as const, start: 5, end: 5 },
    author: "Jordan (sample)",
    open: true,
  },
  {
    id: "c-pdf",
    file_id: "file-pdf",
    parent_id: null as string | null,
    body: "Sample comment. This note is on page 1 of the sample PDF.",
    anchor: { type: "page" as const, page: 1 },
    author: "Jordan (sample)",
    open: true,
  },
]

export const demoServiceEvents = [
  { id: "svc-1", agent_id: "agent-grok", loop_id: "loop-weekly", kind: "skipped" as const, slot_at: ago(5 * 60 * minute), created_at: ago(5 * 60 * minute) },
  { id: "svc-2", agent_id: "agent-grok", loop_id: "loop-weekly", kind: "skipped" as const, slot_at: ago(4 * 60 * minute), created_at: ago(4 * 60 * minute) },
  { id: "svc-3", agent_id: "agent-grok", loop_id: "loop-weekly", kind: "late" as const, slot_at: ago(3 * 60 * minute), created_at: ago(3 * 60 * minute) },
  { id: "svc-4", agent_id: "agent-grok", loop_id: "loop-weekly", kind: "offered" as const, slot_at: ago(2 * 60 * minute), created_at: ago(2 * 60 * minute) },
  { id: "svc-5", agent_id: "agent-claude", loop_id: "loop-digest", kind: "picked_up" as const, slot_at: ago(60 * minute), created_at: ago(60 * minute) },
]

export const demoServiceNotices = [
  {
    id: "notice-grok",
    agent_id: "agent-grok",
    kind: "missing_runs" as const,
    headline: "Missing loop runs",
    body: "Grok's check-ins should be often enough, but they are not arriving. Check that the scheduled task is actually running.",
  },
  {
    id: "notice-claude",
    agent_id: "agent-claude",
    kind: "load" as const,
    headline: "Check-ins are too far apart",
    body: "Add more scheduled check-ins in Claude, e.g. every 1 hour to match your loops.",
  },
]

const claudeNow: CapabilityReport = {
  schema_version: 1,
  agent: { name: "Claude", platform: "Claude", model: "claude-opus" },
  connections: [
    { name: "Gmail", provider: "google", status: "connected", scopes: ["mail.read"], tools_count: 4 },
    { name: "Slack", provider: "slack", status: "needs_auth", notes: "Sample. The workspace token expired." },
    { name: "GitHub", provider: "github", status: "connected", tools_count: 8 },
  ],
  skills: [
    { name: "Draft in the house voice", description: "Sample skill. Writes in the Northwind voice.", source: "user" },
    { name: "Read a thread", description: "Sample skill. Summarises a mail or chat thread.", source: "built-in" },
    { name: "File a pull request", description: "Sample skill. Opens a pull request from a brief.", source: "plugin" },
  ],
  tools: [
    { name: "search", namespace: "gmail", description: "Sample tool." },
    { name: "send", namespace: "gmail" },
    { name: "list_issues", namespace: "github" },
  ],
  reported_at: ago(2 * 60 * minute),
}

const claudeEarlier: CapabilityReport = {
  schema_version: 1,
  agent: { name: "Claude", platform: "Claude" },
  connections: [
    { name: "Gmail", provider: "google", status: "connected" },
    { name: "GitHub", provider: "github", status: "connected" },
  ],
  skills: [
    { name: "Draft in the house voice", description: "Sample skill. Writes in the Northwind voice.", source: "user" },
    { name: "Read a thread", description: "Sample skill. Summarises a mail or chat thread.", source: "built-in" },
  ],
  reported_at: ago(9 * 24 * 60 * minute),
}

export const demoCapabilitySnapshots = [
  { id: "cap-claude-new", agent_id: "agent-claude", payload: claudeNow, created_at: ago(2 * 60 * minute) },
  { id: "cap-claude-old", agent_id: "agent-claude", payload: claudeEarlier, created_at: ago(9 * 24 * 60 * minute) },
]

export const demoSystemTasks = [
  { id: "sys-grok", assignee_agent_id: "agent-grok", system_kind: "system_capability_sync" as const, status: "queued", title: "Sync capabilities" },
]

export const demoBoardFiles = [
  { id: "file-board", board_task_id: "board-stacey", name: "questionnaire-sample.md", content_type: "text/markdown" },
]

export const demoKnowledgeDocuments = [
  {
    id: "gen-company",
    title: "Company information",
    description: "",
    kind: "general" as const,
    sort_order: 0,
    section_key: null as string | null,
    markdown: "Northwind Studio builds operator tools for clinic managers.",
    auto_accept: false,
    created_by_user: demoUserId,
    created_by_agent: null as string | null,
    updated_at: ago(90 * minute),
    version: { id: "ver-company", version: 1, summary: "Who Northwind is.", token_count: 16, mime: "text/markdown", source: "manual", status: "current" },
  },
  {
    id: "gen-instructions",
    title: "Instructions for agents",
    description: "",
    kind: "general" as const,
    sort_order: 1,
    section_key: null,
    markdown: "Read General before you start. Do not invent prices.",
    auto_accept: false,
    created_by_user: demoUserId,
    created_by_agent: null as string | null,
    updated_at: ago(80 * minute),
    version: { id: "ver-instructions", version: 1, summary: "How to work here.", token_count: 14, mime: "text/markdown", source: "manual", status: "current" },
  },
  {
    id: "doc-brand",
    title: "Brand voice",
    description: "How Northwind sounds in public.",
    kind: "document" as const,
    sort_order: 0,
    section_key: null,
    auto_accept: false,
    created_by_user: null as string | null,
    created_by_agent: "agent-claude",
    updated_at: ago(2 * 60 * minute),
    version: { id: "ver-brand-1", version: 1, summary: "Brand voice. Keep sentences short.", token_count: 42, mime: "text/markdown", source: "manual", status: "current" },
  },
  {
    id: "doc-policy",
    title: "Support policy",
    description: "What we promise customers.",
    kind: "document" as const,
    sort_order: 0,
    section_key: null,
    auto_accept: false,
    created_by_user: demoUserId,
    created_by_agent: null as string | null,
    updated_at: ago(5 * 60 * minute),
    version: { id: "ver-policy-1", version: 1, summary: "Support policy. Reply within one working day.", token_count: 36, mime: "text/markdown", source: "upload", status: "current" },
  },
]

export const demoKnowledgeBodies: Record<string, { markdown: string; versions: { id: string; version: number; status: string; summary: string; token_count: number; source: string; markdown: string; created_by_agent: string | null; created_at: string }[] }> = {
  "doc-brand": {
    markdown: "# Brand voice\n\nKeep sentences short. Prefer the product name once, then \"it\".\n\n## Words we use\n\n- workspace, not tenant\n- assistant, not bot",
    versions: [
      { id: "ver-brand-1", version: 1, status: "current", summary: "Brand voice. Keep sentences short.", token_count: 42, source: "manual", markdown: "# Brand voice\n\nKeep sentences short. Prefer the product name once, then \"it\".\n\n## Words we use\n\n- workspace, not tenant\n- assistant, not bot", created_by_agent: null, created_at: ago(3 * 24 * 60 * minute) },
      { id: "ver-brand-2", version: 2, status: "pending", summary: "Brand voice. Keep sentences clear.", token_count: 44, source: "agent", markdown: "# Brand voice\n\nKeep sentences clear. Prefer the product name once, then \"it\".\n\n## Words we use\n\n- workspace, not tenant\n- assistant, not bot", created_by_agent: "agent-claude", created_at: ago(30 * minute) },
    ],
  },
  "doc-policy": {
    markdown: "# Support policy\n\nReply within one working day. Escalate billing questions to a person.",
    versions: [
      { id: "ver-policy-1", version: 1, status: "current", summary: "Support policy. Reply within one working day.", token_count: 36, source: "upload", markdown: "# Support policy\n\nReply within one working day. Escalate billing questions to a person.", created_by_agent: null, created_at: ago(5 * 60 * minute) },
    ],
  },
}

export const demoKnowledgeAssociations = [
  { id: "ka-general-company", document_id: "gen-company", entity_type: "workspace", entity_id: "ws-north", retrieval_mode: "always" as const, pinned_version_id: null as string | null },
  { id: "ka-general-instructions", document_id: "gen-instructions", entity_type: "workspace", entity_id: "ws-north", retrieval_mode: "always" as const, pinned_version_id: null },
  { id: "ka-loop", document_id: "doc-brand", entity_type: "loop", entity_id: "loop-weekly", retrieval_mode: "always" as const, pinned_version_id: null },
  { id: "ka-step", document_id: "doc-policy", entity_type: "loop_step", entity_id: "step-research", retrieval_mode: "on_demand" as const, pinned_version_id: null },
  { id: "ka-workspace", document_id: "doc-policy", entity_type: "workspace", entity_id: "ws-north", retrieval_mode: "always" as const, pinned_version_id: null },
  { id: "ka-board", document_id: "doc-brand", entity_type: "board", entity_id: demoUserId, retrieval_mode: "on_demand" as const, pinned_version_id: null },
  { id: "ka-task", document_id: "doc-brand", entity_type: "task", entity_id: "task-draft", retrieval_mode: "always" as const, pinned_version_id: "ver-brand-1" },
]

export const demoReworks = [
  {
    id: "rw-sample",
    loop_run_id: "run-live",
    step_position: 0,
    note: "Sample rework. Ask Claude to name the source of each note.",
    created_at: ago(40 * minute),
  },
]

export const demoRuns: LoopRun[] = [
  {
    id: "run-live",
    loop_id: "loop-weekly",
    status: "running",
    current_stage: 2,
    started_at: ago(3 * 60 * minute),
    completed_at: null,
  },
  {
    id: "run-done",
    loop_id: "loop-weekly",
    status: "done",
    current_stage: 2,
    started_at: ago(8 * 24 * 60 * minute),
    completed_at: ago(7 * 24 * 60 * minute),
  },
  {
    id: "run-digest",
    loop_id: "loop-digest",
    status: "running",
    current_stage: 0,
    exclusive: false,
    available_at: ago(3 * 60 * minute),
    picked_up_at: null,
    started_at: ago(3 * 60 * minute),
    completed_at: null,
  },
  {
    id: "run-digest-2",
    loop_id: "loop-digest",
    status: "running",
    current_stage: 0,
    exclusive: false,
    available_at: ago(2 * 60 * minute),
    started_at: ago(2 * 60 * minute),
    completed_at: null,
  },
  {
    id: "run-digest-3",
    loop_id: "loop-digest",
    status: "running",
    current_stage: 0,
    exclusive: false,
    available_at: ago(60 * minute),
    started_at: ago(60 * minute),
    completed_at: null,
  },
  {
    id: "run-catalog",
    loop_id: "loop-paused",
    status: "done",
    current_stage: 1,
    started_at: ago(3 * 24 * 60 * minute),
    completed_at: ago(3 * 24 * 60 * minute),
  },
]

export const demoActivity: ActivityRow[] = [
  { id: 1, agent_id: "agent-grok", task_id: "task-approve", event: "completed", detail: { by: "grok", outcome: "ready" }, created_at: ago(6 * minute) },
  { id: 2, agent_id: "agent-claude", task_id: "task-update", event: "claimed", detail: {}, created_at: ago(8 * minute) },
  { id: 3, agent_id: "agent-claude", task_id: "task-draft", event: "handoff", detail: { to: "grok" }, created_at: ago(45 * minute) },
  { id: 4, agent_id: "agent-grok", task_id: "task-failed", event: "failed", detail: { reason: "empty file" }, created_at: ago(6 * 60 * minute) },
  { id: 5, agent_id: null, task_id: "task-queue", event: "created", detail: { by: "human" }, created_at: ago(5 * 60 * minute) },
  { id: 6, agent_id: "agent-grok", task_id: "task-done", event: "completed", detail: { by: "grok" }, created_at: ago(90 * minute) },
]

function callsOn(dayOffset: number, count: number, agentId: string, tool: string): ToolCall[] {
  const start = new Date()
  start.setHours(15, 0, 0, 0)
  start.setDate(start.getDate() - dayOffset)
  return Array.from({ length: count }, (_, index) => ({
    id: dayOffset * 20 + index + 1,
    agent_id: agentId,
    task_id: index % 2 === 0 ? "task-draft" : "task-done",
    tool,
    ok: index !== 3,
    duration_ms: 180 + index * 40,
    input_tokens: 800,
    output_tokens: 220,
    created_at: new Date(start.getTime() - index * minute).toISOString(),
  }))
}

function weekStamp(weekOffset: number, dayOffset: number, hour: number) {
  const date = startOfLocalWeek(new Date())
  date.setDate(date.getDate() + weekOffset * 7 + dayOffset)
  date.setHours(hour, 15, 0, 0)
  return date.toISOString()
}

export const demoBoardTasks: BoardTask[] = [
  {
    id: "board-gas",
    workspace_id: "ws-north",
    owner_user_id: demoUserId,
    title: "Pay the gas bill",
    details: "The November bill landed in email. Account 42 is due Friday.",
    due_at: weekStamp(0, 4, 17),
    source: "email",
    source_ref: "https://mail.example.com/inbox/gas-bill",
    status: "inbox",
    assignee_agent_id: null,
    claimed_by: null,
    result_note: null,
    completed_by: null,
    completed_at: null,
    created_at: weekStamp(0, 0, 8),
    updated_at: weekStamp(0, 0, 8),
  },
  {
    id: "board-stacey",
    workspace_id: "ws-north",
    owner_user_id: demoUserId,
    title: "Send Stacey the cyber sec questionnaire",
    details: "Stacey asked in Teams for the completed security questionnaire before the vendor review.",
    due_at: weekStamp(0, 3, 12),
    source: "teams",
    source_ref: "https://teams.example.com/l/message/stacey-questionnaire",
    status: "assigned",
    assignee_agent_id: "agent-claude",
    claimed_by: null,
    result_note: null,
    completed_by: null,
    completed_at: null,
    created_at: weekStamp(0, 1, 9),
    updated_at: weekStamp(0, 1, 11),
  },
  {
    id: "board-dentist",
    workspace_id: "ws-north",
    owner_user_id: demoUserId,
    title: "Book the dentist",
    details: "The reminder in Slack says the checkup window closes this month.",
    due_at: weekStamp(0, 5, 9),
    source: "slack",
    source_ref: "https://slack.example.com/archives/C01/p123",
    status: "in_progress",
    assignee_agent_id: "agent-grok",
    claimed_by: "agent-grok",
    result_note: null,
    completed_by: null,
    completed_at: null,
    created_at: weekStamp(0, 1, 14),
    updated_at: weekStamp(0, 2, 10),
  },
  {
    id: "board-parking",
    workspace_id: "ws-north",
    owner_user_id: demoUserId,
    title: "Renew the parking permit",
    details: "The city email says the permit expires next week.",
    due_at: weekStamp(1, 1, 9),
    source: "email",
    source_ref: "https://mail.example.com/inbox/parking",
    status: "done",
    assignee_agent_id: "agent-claude",
    claimed_by: null,
    result_note: "Renewed online. The confirmation number is PK-2048.",
    completed_by: "agent",
    completed_at: weekStamp(0, 2, 16),
    created_at: weekStamp(0, 0, 11),
    updated_at: weekStamp(0, 2, 16),
  },
  {
    id: "board-tax",
    workspace_id: "ws-north",
    owner_user_id: demoUserId,
    title: "File the tax receipt",
    details: "Download the receipt from the accountant's email and drop it in the folder.",
    due_at: null,
    source: "email",
    source_ref: "https://mail.example.com/inbox/tax-receipt",
    status: "done",
    assignee_agent_id: null,
    claimed_by: null,
    result_note: "Filed it myself.",
    completed_by: "human",
    completed_at: weekStamp(0, 2, 18),
    created_at: weekStamp(0, 0, 15),
    updated_at: weekStamp(0, 2, 18),
  },
  {
    id: "board-news",
    workspace_id: "ws-north",
    owner_user_id: demoUserId,
    title: "Ignore the vendor newsletter",
    details: "A product update with nothing to do.",
    due_at: null,
    source: "other",
    source_ref: null,
    status: "dismissed",
    assignee_agent_id: null,
    claimed_by: null,
    result_note: null,
    completed_by: null,
    completed_at: null,
    created_at: weekStamp(0, 2, 8),
    updated_at: weekStamp(0, 2, 8),
  },
]

export const demoBoardEvents = [
  { event: "created" as const, created_at: weekStamp(0, 0, 8) },
  { event: "created" as const, created_at: weekStamp(0, 0, 11) },
  { event: "created" as const, created_at: weekStamp(0, 0, 15) },
  { event: "created" as const, created_at: weekStamp(0, 1, 9) },
  { event: "created" as const, created_at: weekStamp(0, 1, 14) },
  { event: "created" as const, created_at: weekStamp(0, 2, 8) },
  { event: "assigned" as const, created_at: weekStamp(0, 1, 11) },
  { event: "assigned" as const, created_at: weekStamp(0, 1, 15) },
  { event: "assigned" as const, created_at: weekStamp(0, 2, 9) },
  { event: "agent_completed" as const, created_at: weekStamp(0, 2, 16) },
  { event: "human_completed" as const, created_at: weekStamp(0, 2, 18) },
  { event: "created" as const, created_at: weekStamp(-1, 1, 10) },
  { event: "created" as const, created_at: weekStamp(-1, 2, 10) },
  { event: "assigned" as const, created_at: weekStamp(-1, 2, 11) },
  { event: "human_completed" as const, created_at: weekStamp(-1, 3, 15) },
]

export const demoToolCalls: ToolCall[] = [
  ...callsOn(0, 4, "agent-claude", "put_artifact"),
  ...callsOn(0, 3, "agent-grok", "search_knowledge"),
  ...callsOn(1, 5, "agent-claude", "claim_task"),
  ...callsOn(2, 2, "agent-grok", "record_fact"),
  ...callsOn(6, 4, "agent-claude", "complete_task"),
  ...callsOn(12, 3, "agent-grok", "list_my_tasks"),
]

for (let day = 0; day < 21; day += 1) {
  const at = ago(day * 24 * 60 * minute)
  demoActivity.push(
    { id: 100 + day, agent_id: "agent-claude", task_id: `sample-claude-${day}`, event: "completed", detail: {}, created_at: at },
    { id: 200 + day, agent_id: "agent-grok", task_id: `sample-grok-${day}`, event: day % 5 === 0 ? "released" : "completed", detail: {}, created_at: at },
  )
  if (day % 4 === 0) demoActivity.push({ id: 300 + day, agent_id: "agent-claude", task_id: `sample-fail-${day}`, event: "failed", detail: {}, created_at: at })
  demoToolCalls.push({ id: 400 + day, agent_id: "agent-claude", task_id: null, tool: "list_my_tasks", ok: true, duration_ms: 40, input_tokens: null, output_tokens: null, created_at: at })
  for (let hour = 0; hour < 4; hour += 1) {
    demoToolCalls.push({ id: 500 + day * 10 + hour, agent_id: "agent-grok", task_id: null, tool: "list_my_tasks", ok: true, duration_ms: 30, input_tokens: null, output_tokens: null, created_at: ago((day * 24 + hour) * 60 * minute) })
  }
  demoServiceEvents.push({
    id: `svc-sample-${day}`,
    agent_id: day % 3 === 0 ? "agent-grok" : "agent-claude",
    loop_id: day % 3 === 0 ? "loop-weekly" : "loop-sweep",
    kind: day % 6 === 0 ? "late" as const : day % 5 === 0 ? "skipped" as const : "picked_up" as const,
    slot_at: at,
    created_at: at,
  })
  demoTasks.push({
    id: `sample-claude-${day}`,
    title: "Sample finished task",
    brief: "Sample.",
    acceptance_criteria: null,
    status: "done",
    priority: 3,
    assignee_capability: null,
    assignee_agent_id: "agent-claude",
    is_human: false,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 1,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: null,
    stage_index: null,
    review_by_capability: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    result_summary: "Sample.",
    completed_by_agent_id: "agent-claude",
    completed_at: at,
    created_at: ago(day * 24 * 60 * minute + 2 * 60 * minute),
    updated_at: at,
  })
  demoRuns.push({
    id: `run-sample-${day}`,
    loop_id: "loop-sweep",
    status: "done",
    current_stage: 0,
    exclusive: false,
    available_at: ago(day * 24 * 60 * minute + 45 * minute),
    picked_up_at: at,
    started_at: ago(day * 24 * 60 * minute + 45 * minute),
    completed_at: at,
  })
}
