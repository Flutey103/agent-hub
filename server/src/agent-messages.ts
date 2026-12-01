import {
  BODY_MAX,
  DAILY_SEND_CAP,
  DEFAULT_MAX_MESSAGES,
  HARD_MESSAGE_CAP,
  MAX_PARENT_DEPTH,
  OPEN_CONVERSATION_STATUSES,
  OUTCOME_MAX,
  REFERENCE_LIMIT,
  SUBJECT_MAX,
  deadlineFor,
  normalizeSubject,
  otherParticipant,
  responseRequiredFor,
  type AgentMessageType,
  type ContextReference,
  type ConversationStatus,
} from "../../shared/agent-messages.js";
import { db, HubError } from "./db.js";
import { requireMembership, requireWorkspaceAdmin } from "./tenant.js";
import type { Agent } from "./types.js";

const WAITING: ConversationStatus[] = ["awaiting_recipient", "awaiting_initiator", "open"];
const REFERENCE_TABLE: Record<ContextReference["type"], string> = {
  knowledge: "knowledge_documents",
  artifact: "artifacts",
  task: "tasks",
  loop_file: "loop_files",
};

interface ConversationRow {
  id: string;
  workspace_id: string;
  parent_conversation_id: string | null;
  type: AgentMessageType;
  initiator_agent_id: string;
  recipient_agent_id: string;
  initiator_owner_user_id: string | null;
  recipient_owner_user_id: string | null;
  subject: string;
  subject_norm?: string;
  expected_outcome: string;
  response_required: boolean;
  deadline_at: string | null;
  status: ConversationStatus;
  turn_agent_id: string | null;
  message_count: number;
  max_messages: number;
  escalation_reason: string | null;
  escalated_at: string | null;
  closed_by: "agent" | "user" | "system" | null;
  closed_at: string | null;
  decision: "approved" | "declined" | null;
  decided_by_user: string | null;
  linked_task_id: string | null;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  workspace_id: string;
  conversation_id: string;
  sender_agent_id: string | null;
  sender_user_id: string | null;
  kind: "message" | "reply" | "escalation" | "decision" | "system";
  body: string;
  context_references: ContextReference[];
  picked_up_at: string | null;
  created_at: string;
}

interface AgentBrief {
  id: string;
  name: string;
  is_active: boolean;
  workspace_id: string;
  created_by: string | null;
}

async function logMessage(workspaceId: string, agentId: string | null, event: string, detail: Record<string, unknown>) {
  const saved = await db.from("activity").insert({ workspace_id: workspaceId, agent_id: agentId, task_id: null, event, detail });
  if (saved.error) throw new HubError(saved.error.message, 500);
}

function workspaceOf(agent: Agent): string {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  return agent.workspace_id;
}

function cleanText(value: string, max: number, label: string): string {
  const text = value.trim();
  if (!text) throw new HubError(`${label} is required.`, 400);
  if (text.length > max) throw new HubError(`${label} must be ${max} characters or fewer.`, 400);
  return text;
}

async function conversationsIn(workspaceId: string): Promise<ConversationRow[]> {
  const listed = await db.from("agent_conversations").select("*").eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as ConversationRow[];
}

async function messagesIn(conversationId: string, workspaceId: string): Promise<MessageRow[]> {
  const listed = await db.from("agent_messages").select("*").eq("conversation_id", conversationId).eq("workspace_id", workspaceId).order("created_at", { ascending: true });
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as MessageRow[];
}

async function loadAgent(workspaceId: string, id: string): Promise<AgentBrief> {
  const found = await db.from("agents").select("id, name, is_active, workspace_id, created_by").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (!found.data) throw new HubError("That assistant is not in this workspace", 404);
  return found.data as AgentBrief;
}

async function loadConversation(workspaceId: string, id: string): Promise<ConversationRow> {
  const found = await db.from("agent_conversations").select("*").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (!found.data) throw new HubError("Conversation not found", 404);
  return found.data as ConversationRow;
}

function participant(conversation: ConversationRow, agentId: string): boolean {
  return conversation.initiator_agent_id === agentId || conversation.recipient_agent_id === agentId;
}

async function grantsFrom(workspaceId: string, fromId: string) {
  const listed = await db.from("agent_contact_grants").select("*").eq("workspace_id", workspaceId).eq("from_agent_id", fromId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as { to_agent_id: string; allowed_types: AgentMessageType[] }[];
}

async function assertMaySend(sender: AgentBrief, recipient: AgentBrief, type: AgentMessageType) {
  if (!sender.is_active || !recipient.is_active) throw new HubError("Both assistants must be active.", 400);
  if (sender.workspace_id !== recipient.workspace_id) throw new HubError("Cross-workspace messages are refused.", 404);
  if (sender.id === recipient.id) throw new HubError("An assistant cannot message itself.", 400);
  if (sender.created_by && sender.created_by === recipient.created_by) return;
  const grants = await grantsFrom(sender.workspace_id, sender.id);
  const grant = grants.find((item) => item.to_agent_id === recipient.id);
  if (!grant || !(grant.allowed_types ?? []).includes(type)) throw new HubError("You do not have permission to send that kind of message to this assistant.", 403);
}

async function assertReferences(workspaceId: string, sender: AgentBrief, recipient: AgentBrief, references: ContextReference[]) {
  if (references.length > REFERENCE_LIMIT) throw new HubError("A message can cite at most 10 references.", 400);
  for (const reference of references) {
    if (!REFERENCE_TABLE[reference.type]) throw new HubError("That reference type is not allowed.", 400);
    const table = REFERENCE_TABLE[reference.type];
    const found = await db.from(table).select("id, workspace_id").eq("id", reference.id).eq("workspace_id", workspaceId).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    if (!found.data) {
      const board = reference.type === "task"
        ? await db.from("board_tasks").select("id, owner_user_id, workspace_id").eq("id", reference.id).eq("workspace_id", workspaceId).maybeSingle()
        : { data: null, error: null };
      if (board.error) throw new HubError(board.error.message, 500);
      if (board.data) {
        const owner = (board.data as { owner_user_id: string }).owner_user_id;
        if (owner !== sender.created_by || owner !== recipient.created_by) throw new HubError("A personal board task cannot be shared with another person's assistant.", 403);
        throw new HubError("Cite a shared task, not a personal board task.", 400);
      }
      throw new HubError("That reference is not in this workspace.", 404);
    }
  }
}

async function sentToday(workspaceId: string, agentId: string, now: Date): Promise<number> {
  const listed = await db.from("agent_messages").select("id, created_at, sender_agent_id").eq("workspace_id", workspaceId).eq("sender_agent_id", agentId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  return ((listed.data ?? []) as { created_at: string }[]).filter((row) => new Date(row.created_at).getTime() >= cutoff).length;
}

async function parentDepth(workspaceId: string, parentId: string): Promise<number> {
  let depth = 0;
  let current: string | null = parentId;
  while (current) {
    const row = await loadConversation(workspaceId, current);
    depth += 1;
    current = row.parent_conversation_id;
    if (depth > MAX_PARENT_DEPTH) return depth;
  }
  return depth;
}

async function insertMessage(input: {
  workspaceId: string;
  conversationId: string;
  senderAgentId?: string | null;
  senderUserId?: string | null;
  kind: MessageRow["kind"];
  body: string;
  references?: ContextReference[];
}) {
  const saved = await db.from("agent_messages").insert({
    workspace_id: input.workspaceId,
    conversation_id: input.conversationId,
    sender_agent_id: input.senderAgentId ?? null,
    sender_user_id: input.senderUserId ?? null,
    kind: input.kind,
    body: input.body,
    context_references: input.references ?? [],
    created_at: new Date().toISOString(),
  }).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the message", 500);
  return saved.data as MessageRow;
}

async function patchConversation(workspaceId: string, id: string, patch: Record<string, unknown>) {
  const saved = await db.from("agent_conversations").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).eq("workspace_id", workspaceId).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the conversation", 500);
  return saved.data as ConversationRow;
}

async function escalate(conversation: ConversationRow, reason: string, expire: boolean) {
  await insertMessage({
    workspaceId: conversation.workspace_id,
    conversationId: conversation.id,
    kind: "escalation",
    body: reason,
  });
  return patchConversation(conversation.workspace_id, conversation.id, {
    status: expire ? "expired" : "escalated",
    escalation_reason: reason,
    escalated_at: new Date().toISOString(),
    turn_agent_id: null,
  });
}

async function createDelegatedTask(conversation: ConversationRow, summary: string) {
  const inserted = await db.from("tasks").insert({
    workspace_id: conversation.workspace_id,
    title: conversation.subject,
    brief: `${conversation.expected_outcome}\n\n${summary}`,
    acceptance_criteria: conversation.expected_outcome,
    status: "queued",
    priority: 3,
    assignee_agent_id: conversation.recipient_agent_id,
    is_human: false,
    created_by_agent: conversation.initiator_agent_id,
    conversation_id: conversation.id,
    input_artifact_ids: [],
    output_artifact_ids: [],
  }).select("id").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the delegated task", 500);
  const taskId = (inserted.data as { id: string }).id;
  await logMessage(conversation.workspace_id, conversation.recipient_agent_id, "created", { conversation_id: conversation.id, task_id: taskId, by: "delegate" });
  return taskId;
}

export async function sendAgentMessage(agent: Agent, input: {
  recipientAgentId: string;
  type: AgentMessageType;
  subject: string;
  expectedOutcome: string;
  message: string;
  references?: ContextReference[];
  responseRequired?: boolean;
  deadline?: string | null;
  parentConversationId?: string | null;
  maxMessages?: number;
}) {
  const workspaceId = workspaceOf(agent);
  const now = new Date();
  const sender = await loadAgent(workspaceId, agent.id);
  const recipient = await loadAgent(workspaceId, input.recipientAgentId);
  await assertMaySend(sender, recipient, input.type);
  const subject = cleanText(input.subject, SUBJECT_MAX, "Subject");
  const expected = cleanText(input.expectedOutcome, OUTCOME_MAX, "Expected outcome");
  const body = cleanText(input.message, BODY_MAX, "Message");
  const references = input.references ?? [];
  await assertReferences(workspaceId, sender, recipient, references);
  if ((await sentToday(workspaceId, sender.id, now)) >= DAILY_SEND_CAP) throw new HubError("This assistant has reached the daily limit of 20 messages.", 429);
  const norm = normalizeSubject(subject);
  const existing = (await conversationsIn(workspaceId)).find((row) =>
    row.initiator_agent_id === sender.id &&
    row.recipient_agent_id === recipient.id &&
    normalizeSubject(row.subject) === norm &&
    OPEN_CONVERSATION_STATUSES.includes(row.status)
  );
  if (existing) throw new HubError("There is already an open conversation with that subject.", 409);
  let parentId: string | null = input.parentConversationId ?? null;
  if (parentId) {
    const parent = await loadConversation(workspaceId, parentId);
    if (!participant(parent, sender.id)) throw new HubError("You are not part of that conversation.", 403);
    const depth = await parentDepth(workspaceId, parentId);
    if (depth >= MAX_PARENT_DEPTH) throw new HubError("A conversation can only be nested two levels deep.", 400);
  }
  const required = responseRequiredFor(input.type, input.responseRequired);
  const deadline = deadlineFor(input.type, input.deadline, now);
  const maxMessages = Math.min(input.maxMessages ?? DEFAULT_MAX_MESSAGES, HARD_MESSAGE_CAP);
  const inform = input.type === "inform";
  const inserted = await db.from("agent_conversations").insert({
    workspace_id: workspaceId,
    parent_conversation_id: parentId,
    type: input.type,
    initiator_agent_id: sender.id,
    recipient_agent_id: recipient.id,
    initiator_owner_user_id: sender.created_by,
    recipient_owner_user_id: recipient.created_by,
    subject,
    expected_outcome: expected,
    response_required: required,
    deadline_at: deadline,
    status: inform ? "closed" : "awaiting_recipient",
    turn_agent_id: inform ? null : recipient.id,
    message_count: 1,
    max_messages: maxMessages,
    closed_by: inform ? "system" : null,
    closed_at: inform ? now.toISOString() : null,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  }).select("*").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not start the conversation", 500);
  const conversation = inserted.data as ConversationRow;
  await insertMessage({ workspaceId, conversationId: conversation.id, senderAgentId: sender.id, kind: "message", body, references });
  await logMessage(workspaceId, sender.id, "agent_message_sent", { conversation_id: conversation.id, type: input.type, to: recipient.id });
  return { conversation_id: conversation.id, status: conversation.status, turn_agent_id: conversation.turn_agent_id };
}

export async function replyToAgentMessage(agent: Agent, input: {
  conversationId?: string | null;
  messageId?: string | null;
  response: string;
  references?: ContextReference[];
  close?: boolean;
  delegate?: "accept" | "decline" | null;
}) {
  const workspaceId = workspaceOf(agent);
  let conversationId = input.conversationId ?? null;
  if (!conversationId && input.messageId) {
    const message = await db.from("agent_messages").select("conversation_id").eq("id", input.messageId).eq("workspace_id", workspaceId).maybeSingle();
    if (message.error) throw new HubError(message.error.message, 500);
    conversationId = (message.data as { conversation_id?: string } | null)?.conversation_id ?? null;
  }
  if (!conversationId) throw new HubError("Name the conversation to reply to.", 400);
  const conversation = await loadConversation(workspaceId, conversationId);
  if (!participant(conversation, agent.id)) throw new HubError("You are not part of that conversation.", 403);
  if (conversation.type === "inform" || conversation.status === "closed") throw new HubError("An inform does not take a reply. It closed when it was delivered.", 400);
  if (conversation.status === "expired" || conversation.status === "declined" || conversation.status === "escalated") {
    throw new HubError("This conversation is with a person now. Reply from the hub, or wait for them.", 409);
  }
  if (conversation.turn_agent_id !== agent.id) throw new HubError("It is not your turn.", 409);
  if (conversation.type === "approve" && input.delegate) throw new HubError("An assistant cannot approve or decline. Only the recipient's owner can.", 403);
  if (conversation.type === "ask" && input.delegate) throw new HubError("An ask cannot create, assign, or approve a task. Open a new delegate conversation instead.", 400);
  if (input.delegate && conversation.type !== "delegate") throw new HubError("Only a delegation can be accepted or declined.", 400);
  const body = cleanText(input.response, BODY_MAX, "Reply");
  const references = input.references ?? [];
  const sender = await loadAgent(workspaceId, agent.id);
  const otherId = otherParticipant(conversation, agent.id);
  const other = await loadAgent(workspaceId, otherId);
  await assertReferences(workspaceId, sender, other, references);
  if ((await sentToday(workspaceId, agent.id, new Date())) >= DAILY_SEND_CAP) throw new HubError("This assistant has reached the daily limit of 20 messages.", 429);

  if (conversation.type === "delegate" && agent.id === conversation.recipient_agent_id && !conversation.linked_task_id) {
    if (input.delegate !== "accept" && input.delegate !== "decline") throw new HubError("Accept or decline this delegation.", 400);
    await insertMessage({ workspaceId, conversationId: conversation.id, senderAgentId: agent.id, kind: "reply", body, references });
    if (input.delegate === "decline") {
      const closed = await patchConversation(workspaceId, conversation.id, {
        status: "declined",
        message_count: conversation.message_count + 1,
        turn_agent_id: null,
        closed_by: "agent",
        closed_at: new Date().toISOString(),
      });
      await logMessage(workspaceId, agent.id, "agent_message_declined", { conversation_id: conversation.id });
      return { conversation_id: closed.id, status: closed.status, linked_task_id: null };
    }
    const sameOwner = Boolean(conversation.initiator_owner_user_id && conversation.initiator_owner_user_id === conversation.recipient_owner_user_id);
    if (!sameOwner) {
      const waiting = await patchConversation(workspaceId, conversation.id, {
        status: "escalated",
        message_count: conversation.message_count + 1,
        turn_agent_id: null,
        escalation_reason: "This delegation needs the recipient's owner to approve it before a task is created.",
        escalated_at: new Date().toISOString(),
      });
      await insertMessage({ workspaceId, conversationId: conversation.id, kind: "escalation", body: waiting.escalation_reason ?? "Waiting for a person." });
      await logMessage(workspaceId, agent.id, "agent_message_escalated", { conversation_id: conversation.id, reason: "cross_owner_delegate" });
      return { conversation_id: waiting.id, status: waiting.status, linked_task_id: null };
    }
    const taskId = await createDelegatedTask(conversation, body);
    const closed = await patchConversation(workspaceId, conversation.id, {
      status: "closed",
      message_count: conversation.message_count + 1,
      turn_agent_id: null,
      linked_task_id: taskId,
      closed_by: "agent",
      closed_at: new Date().toISOString(),
    });
    return { conversation_id: closed.id, status: closed.status, linked_task_id: taskId };
  }

  const nextCount = conversation.message_count + 1;
  await insertMessage({ workspaceId, conversationId: conversation.id, senderAgentId: agent.id, kind: "reply", body, references });
  if (nextCount >= conversation.max_messages) {
    const escalated = await escalate({ ...conversation, message_count: nextCount }, "The message cap was reached.", false);
    await patchConversation(workspaceId, conversation.id, { message_count: nextCount });
    await logMessage(workspaceId, agent.id, "agent_message_escalated", { conversation_id: conversation.id, reason: "cap" });
    return { conversation_id: escalated.id, status: "escalated" as const, linked_task_id: conversation.linked_task_id };
  }
  if (input.close) {
    const closed = await patchConversation(workspaceId, conversation.id, {
      status: "closed",
      message_count: nextCount,
      turn_agent_id: null,
      closed_by: "agent",
      closed_at: new Date().toISOString(),
    });
    return { conversation_id: closed.id, status: closed.status, linked_task_id: closed.linked_task_id };
  }
  const nextTurn = otherParticipant(conversation, agent.id);
  const status: ConversationStatus = nextTurn === conversation.recipient_agent_id ? "awaiting_recipient" : "awaiting_initiator";
  const updated = await patchConversation(workspaceId, conversation.id, { status, turn_agent_id: nextTurn, message_count: nextCount });
  await logMessage(workspaceId, agent.id, "agent_message_replied", { conversation_id: conversation.id });
  return { conversation_id: updated.id, status: updated.status, turn_agent_id: updated.turn_agent_id };
}

export async function escalateToHuman(agent: Agent, input: { conversationId: string; reason: string }) {
  const workspaceId = workspaceOf(agent);
  const conversation = await loadConversation(workspaceId, input.conversationId);
  if (!participant(conversation, agent.id)) throw new HubError("You are not part of that conversation.", 403);
  if (!WAITING.includes(conversation.status) && conversation.status !== "open") throw new HubError("That conversation is already finished.", 409);
  const reason = cleanText(input.reason, BODY_MAX, "Reason");
  const escalated = await escalate(conversation, reason, false);
  await logMessage(workspaceId, agent.id, "agent_message_escalated", { conversation_id: conversation.id, reason });
  return { conversation_id: escalated.id, status: escalated.status };
}

export async function getAgentInbox(agent: Agent) {
  const workspaceId = workspaceOf(agent);
  const me = await loadAgent(workspaceId, agent.id);
  const conversations = await conversationsIn(workspaceId);
  const mine = conversations.filter((row) => participant(row, me.id));
  const agents = await db.from("agents").select("id, name, is_active, created_by, workspace_id").eq("workspace_id", workspaceId);
  if (agents.error) throw new HubError(agents.error.message, 500);
  const roster = (agents.data ?? []) as AgentBrief[];
  const nameOf = (id: string) => roster.find((item) => item.id === id)?.name ?? "Assistant";
  const view = (row: ConversationRow) => ({
    id: row.id,
    type: row.type,
    subject: row.subject,
    expected_outcome: row.expected_outcome,
    status: row.status,
    deadline_at: row.deadline_at,
    message_count: row.message_count,
    max_messages: row.max_messages,
    turn_agent_id: row.turn_agent_id,
    other_agent_id: otherParticipant(row, me.id),
    other_agent_name: nameOf(otherParticipant(row, me.id)),
  });
  const waitingOnMe = mine.filter((row) => row.turn_agent_id === me.id && WAITING.includes(row.status)).map(view);
  const waitingOnOthers = mine.filter((row) => row.turn_agent_id && row.turn_agent_id !== me.id && WAITING.includes(row.status)).map(view);
  const grants = await grantsFrom(workspaceId, me.id);
  const contacts = [];
  for (const other of roster) {
    if (other.id === me.id || !other.is_active) continue;
    const sameOwner = Boolean(me.created_by && me.created_by === other.created_by);
    const allowed = sameOwner ? (["inform", "ask", "delegate", "approve"] as AgentMessageType[]) : (grants.find((grant) => grant.to_agent_id === other.id)?.allowed_types ?? []);
    if (!allowed.length) continue;
    contacts.push({ id: other.id, name: other.name, same_owner: sameOwner, allowed_types: allowed });
  }
  for (const row of waitingOnMe) {
    const thread = await messagesIn(row.id, workspaceId);
    const latest = thread[thread.length - 1];
    if (latest && !latest.picked_up_at) {
      await db.from("agent_messages").update({ picked_up_at: new Date().toISOString() }).eq("id", latest.id).eq("workspace_id", workspaceId);
    }
  }
  return { waiting_on_me: waitingOnMe, waiting_on_others: waitingOnOthers, contacts };
}

export async function messageTasksFor(agent: Agent) {
  const inbox = await getAgentInbox(agent);
  const conversations = await conversationsIn(workspaceOf(agent));
  return inbox.waiting_on_me.map((item) => {
    const row = conversations.find((conversation) => conversation.id === item.id);
    return {
      id: item.id,
      title: item.subject,
      status: "queued" as const,
      priority: 2,
      capability: null,
      due_at: item.deadline_at,
      lease_expires_at: null,
      brief_preview: (row?.expected_outcome ?? item.subject).slice(0, 240),
      kind: "agent_message" as const,
      message_type: item.type,
      sender: item.other_agent_name,
      deadline: item.deadline_at,
    };
  });
}

export async function expireDueConversations(now = new Date()): Promise<number> {
  const listed = await db.from("agent_conversations").select("*");
  if (listed.error) throw new HubError(listed.error.message, 500);
  let count = 0;
  for (const row of (listed.data ?? []) as ConversationRow[]) {
    if (!row.deadline_at || !WAITING.includes(row.status)) continue;
    if (new Date(row.deadline_at).getTime() > now.getTime()) continue;
    await escalate(row, "Deadline passed.", true);
    await logMessage(row.workspace_id, null, "agent_message_expired", { conversation_id: row.id });
    count += 1;
  }
  return count;
}

function needsPerson(row: ConversationRow): boolean {
  if (row.status === "escalated" || row.status === "expired") return true;
  if (row.type === "approve" && row.status !== "closed" && row.status !== "declined" && !row.decision) return true;
  return false;
}

export async function listConversationsForUser(userId: string, workspaceId: string) {
  await requireMembership(userId, workspaceId);
  const rows = await conversationsIn(workspaceId);
  const agents = await db.from("agents").select("id, name").eq("workspace_id", workspaceId);
  if (agents.error) throw new HubError(agents.error.message, 500);
  const names = new Map(((agents.data ?? []) as { id: string; name: string }[]).map((agent) => [agent.id, agent.name]));
  const present = (row: ConversationRow) => ({
    ...row,
    initiator_name: names.get(row.initiator_agent_id) ?? "Assistant",
    recipient_name: names.get(row.recipient_agent_id) ?? "Assistant",
    needs_person: needsPerson(row),
  });
  const all = rows.map(present).sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  return {
    needs_person: all.filter((row) => row.needs_person),
    in_progress: all.filter((row) => !row.needs_person && WAITING.includes(row.status)),
    closed: all.filter((row) => row.status === "closed" || row.status === "declined"),
  };
}

export async function conversationForUser(userId: string, workspaceId: string, conversationId: string) {
  await requireMembership(userId, workspaceId);
  const conversation = await loadConversation(workspaceId, conversationId);
  const messages = await messagesIn(conversationId, workspaceId);
  const agents = await db.from("agents").select("id, name").eq("workspace_id", workspaceId);
  const names = new Map(((agents.data ?? []) as { id: string; name: string }[]).map((agent) => [agent.id, agent.name]));
  return {
    conversation: {
      ...conversation,
      initiator_name: names.get(conversation.initiator_agent_id) ?? "Assistant",
      recipient_name: names.get(conversation.recipient_agent_id) ?? "Assistant",
      needs_person: needsPerson(conversation),
    },
    messages,
  };
}

export async function replyAsUser(userId: string, workspaceId: string, conversationId: string, body: string) {
  await requireMembership(userId, workspaceId);
  const conversation = await loadConversation(workspaceId, conversationId);
  const text = cleanText(body, BODY_MAX, "Reply");
  await insertMessage({ workspaceId, conversationId, senderUserId: userId, kind: "reply", body: text });
  const nextCount = conversation.message_count + 1;
  return patchConversation(workspaceId, conversationId, {
    message_count: nextCount,
    status: "awaiting_initiator",
    turn_agent_id: conversation.initiator_agent_id,
    escalation_reason: null,
  });
}

export async function closeConversation(userId: string, workspaceId: string, conversationId: string) {
  await requireMembership(userId, workspaceId);
  await loadConversation(workspaceId, conversationId);
  return patchConversation(workspaceId, conversationId, {
    status: "closed",
    turn_agent_id: null,
    closed_by: "user",
    closed_at: new Date().toISOString(),
  });
}

export async function decideApproval(userId: string, workspaceId: string, conversationId: string, decision: "approved" | "declined") {
  await requireMembership(userId, workspaceId);
  const conversation = await loadConversation(workspaceId, conversationId);
  if (conversation.type !== "approve") throw new HubError("Only an approval can be decided here.", 400);
  if (conversation.recipient_owner_user_id && conversation.recipient_owner_user_id !== userId) {
    throw new HubError("Only the recipient's owner can approve or decline.", 403);
  }
  await insertMessage({
    workspaceId,
    conversationId,
    senderUserId: userId,
    kind: "decision",
    body: decision === "approved" ? "Approved." : "Declined.",
  });
  return patchConversation(workspaceId, conversationId, {
    decision,
    decided_by_user: userId,
    status: "closed",
    turn_agent_id: null,
    closed_by: "user",
    closed_at: new Date().toISOString(),
    message_count: conversation.message_count + 1,
  });
}

export async function approveCrossOwnerDelegate(userId: string, workspaceId: string, conversationId: string) {
  await requireMembership(userId, workspaceId);
  const conversation = await loadConversation(workspaceId, conversationId);
  if (conversation.type !== "delegate") throw new HubError("That conversation is not a delegation.", 400);
  if (conversation.linked_task_id) return { conversation, task_id: conversation.linked_task_id };
  if (conversation.recipient_owner_user_id && conversation.recipient_owner_user_id !== userId) {
    throw new HubError("Only the recipient's owner can allow this delegation.", 403);
  }
  const taskId = await createDelegatedTask(conversation, conversation.expected_outcome);
  const updated = await patchConversation(workspaceId, conversationId, {
    linked_task_id: taskId,
    status: "closed",
    turn_agent_id: null,
    closed_by: "user",
    closed_at: new Date().toISOString(),
    escalation_reason: null,
  });
  await insertMessage({ workspaceId, conversationId, senderUserId: userId, kind: "decision", body: "Delegation allowed. A task was created." });
  return { conversation: updated, task_id: taskId };
}

export async function listGrants(userId: string, workspaceId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const listed = await db.from("agent_contact_grants").select("*").eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return { grants: listed.data ?? [] };
}

export async function upsertGrant(userId: string, workspaceId: string, input: { fromAgentId: string; toAgentId: string; allowedTypes: AgentMessageType[] }) {
  await requireWorkspaceAdmin(userId, workspaceId);
  await loadAgent(workspaceId, input.fromAgentId);
  await loadAgent(workspaceId, input.toAgentId);
  if (input.fromAgentId === input.toAgentId) throw new HubError("Choose two different assistants.", 400);
  const types = [...new Set(input.allowedTypes)];
  if (!types.length) throw new HubError("Choose at least one message type.", 400);
  const existing = await db.from("agent_contact_grants").select("id").eq("workspace_id", workspaceId).eq("from_agent_id", input.fromAgentId).eq("to_agent_id", input.toAgentId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (existing.data) {
    const saved = await db.from("agent_contact_grants").update({ allowed_types: types, granted_by_user: userId }).eq("id", (existing.data as { id: string }).id).eq("workspace_id", workspaceId).select("*").single();
    if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the grant", 500);
    return saved.data;
  }
  const inserted = await db.from("agent_contact_grants").insert({
    workspace_id: workspaceId,
    from_agent_id: input.fromAgentId,
    to_agent_id: input.toAgentId,
    allowed_types: types,
    granted_by_user: userId,
  }).select("*").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the grant", 500);
  return inserted.data;
}

export async function deleteGrant(userId: string, workspaceId: string, grantId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const removed = await db.from("agent_contact_grants").delete().eq("id", grantId).eq("workspace_id", workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { ok: true };
}
