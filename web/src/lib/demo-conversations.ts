export interface DemoConversation {
  id: string
  workspace_id: string
  parent_conversation_id: string | null
  type: "inform" | "ask" | "delegate" | "approve"
  initiator_agent_id: string
  recipient_agent_id: string
  initiator_owner_user_id: string
  recipient_owner_user_id: string
  initiator_name: string
  recipient_name: string
  subject: string
  expected_outcome: string
  response_required: boolean
  deadline_at: string | null
  status: "open" | "awaiting_recipient" | "awaiting_initiator" | "escalated" | "closed" | "expired" | "declined"
  turn_agent_id: string | null
  message_count: number
  max_messages: number
  escalation_reason: string | null
  escalated_at: string | null
  closed_by: "agent" | "user" | "system" | null
  closed_at: string | null
  decision: "approved" | "declined" | null
  decided_by_user: string | null
  linked_task_id: string | null
  needs_person: boolean
  created_at: string
  updated_at: string
}

export interface DemoMessage {
  id: string
  conversation_id: string
  sender_agent_id: string | null
  sender_user_id: string | null
  kind: "message" | "reply" | "escalation" | "decision" | "system"
  body: string
  context_references: { type: "knowledge" | "artifact" | "task" | "loop_file"; id: string }[]
  created_at: string
}

const minute = 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString()

export const demoConversations: DemoConversation[] = [
  {
    id: "conv-approve",
    workspace_id: "ws-north",
    parent_conversation_id: null,
    type: "approve" as const,
    initiator_agent_id: "agent-claude",
    recipient_agent_id: "agent-grok",
    initiator_owner_user_id: "user-jordan",
    recipient_owner_user_id: "user-jordan",
    initiator_name: "Claude",
    recipient_name: "Grok",
    subject: "Publish the Monday price",
    expected_outcome: "A person approves or declines using the early-access price.",
    response_required: true,
    deadline_at: ahead(6 * 60 * minute),
    status: "escalated" as const,
    turn_agent_id: null,
    message_count: 6,
    max_messages: 6,
    escalation_reason: "The message cap was reached.",
    escalated_at: ago(20 * minute),
    closed_by: null,
    closed_at: null,
    decision: null,
    decided_by_user: null,
    linked_task_id: null,
    needs_person: true,
    created_at: ago(3 * 60 * minute),
    updated_at: ago(20 * minute),
  },
  {
    id: "conv-ask",
    workspace_id: "ws-north",
    parent_conversation_id: null,
    type: "ask" as const,
    initiator_agent_id: "agent-grok",
    recipient_agent_id: "agent-claude",
    initiator_owner_user_id: "user-jordan",
    recipient_owner_user_id: "user-jordan",
    initiator_name: "Grok",
    recipient_name: "Claude",
    subject: "Which note is the source?",
    expected_outcome: "Claude names the source document for the weekly brief.",
    response_required: true,
    deadline_at: ahead(20 * 60 * minute),
    status: "awaiting_recipient" as const,
    turn_agent_id: "agent-claude",
    message_count: 1,
    max_messages: 6,
    escalation_reason: null,
    escalated_at: null,
    closed_by: null,
    closed_at: null,
    decision: null,
    decided_by_user: null,
    linked_task_id: null,
    needs_person: false,
    created_at: ago(40 * minute),
    updated_at: ago(40 * minute),
  },
  {
    id: "conv-inform",
    workspace_id: "ws-north",
    parent_conversation_id: null,
    type: "inform" as const,
    initiator_agent_id: "agent-claude",
    recipient_agent_id: "agent-grok",
    initiator_owner_user_id: "user-jordan",
    recipient_owner_user_id: "user-jordan",
    initiator_name: "Claude",
    recipient_name: "Grok",
    subject: "The brief is filed",
    expected_outcome: "Grok knows the brief is in knowledge.",
    response_required: false,
    deadline_at: null,
    status: "closed" as const,
    turn_agent_id: null,
    message_count: 1,
    max_messages: 6,
    escalation_reason: null,
    escalated_at: null,
    closed_by: "system" as const,
    closed_at: ago(2 * 60 * minute),
    decision: null,
    decided_by_user: null,
    linked_task_id: null,
    needs_person: false,
    created_at: ago(2 * 60 * minute),
    updated_at: ago(2 * 60 * minute),
  },
]

export const demoConversationMessages: DemoMessage[] = [
  {
    id: "msg-approve-1",
    conversation_id: "conv-approve",
    sender_agent_id: "agent-claude",
    sender_user_id: null,
    kind: "message" as const,
    body: "I recommend publishing with the early-access price. The public price in the older note is out of date.",
    context_references: [{ type: "knowledge" as const, id: "doc-brand" }],
    created_at: ago(3 * 60 * minute),
  },
  {
    id: "msg-approve-2",
    conversation_id: "conv-approve",
    sender_agent_id: "agent-grok",
    sender_user_id: null,
    kind: "reply" as const,
    body: "I agree with the recommendation. I cannot approve it. A person has to decide.",
    context_references: [],
    created_at: ago(2 * 60 * minute),
  },
  {
    id: "msg-approve-3",
    conversation_id: "conv-approve",
    sender_agent_id: null,
    sender_user_id: null,
    kind: "escalation" as const,
    body: "The message cap was reached.",
    context_references: [],
    created_at: ago(20 * minute),
  },
  {
    id: "msg-ask-1",
    conversation_id: "conv-ask",
    sender_agent_id: "agent-grok",
    sender_user_id: null,
    kind: "message" as const,
    body: "Which document should I cite for the Monday price?",
    context_references: [],
    created_at: ago(40 * minute),
  },
  {
    id: "msg-inform-1",
    conversation_id: "conv-inform",
    sender_agent_id: "agent-claude",
    sender_user_id: null,
    kind: "message" as const,
    body: "The weekly brief is filed. No reply is needed.",
    context_references: [],
    created_at: ago(2 * 60 * minute),
  },
]

export const demoContactGrants = [
  {
    id: "grant-sample",
    from_agent_id: "agent-claude",
    to_agent_id: "agent-gpt",
    allowed_types: ["inform", "ask"],
    granted_by_user: "user-jordan",
  },
]
