export const MESSAGE_TYPES = ["inform", "ask", "delegate", "approve"] as const;
export type AgentMessageType = (typeof MESSAGE_TYPES)[number];

export const CONVERSATION_STATUSES = [
  "open",
  "awaiting_recipient",
  "awaiting_initiator",
  "escalated",
  "closed",
  "expired",
  "declined",
] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export const REFERENCE_TYPES = ["knowledge", "artifact", "task", "loop_file"] as const;
export type ContextReferenceType = (typeof REFERENCE_TYPES)[number];

export interface ContextReference {
  type: ContextReferenceType;
  id: string;
  version?: number;
}

export const BODY_MAX = 4000;
export const SUBJECT_MAX = 200;
export const OUTCOME_MAX = 1000;
export const REFERENCE_LIMIT = 10;
export const DEFAULT_MAX_MESSAGES = 6;
export const HARD_MESSAGE_CAP = 12;
export const DEFAULT_DEADLINE_HOURS = 48;
export const MAX_DEADLINE_DAYS = 14;
export const DAILY_SEND_CAP = 20;
export const MAX_PARENT_DEPTH = 2;

export const OPEN_CONVERSATION_STATUSES: ConversationStatus[] = ["open", "awaiting_recipient", "awaiting_initiator", "escalated"];

export function normalizeSubject(subject: string): string {
  return subject.trim().replace(/\s+/g, " ").toLowerCase();
}

export function responseRequiredFor(type: AgentMessageType, requested?: boolean): boolean {
  if (type === "inform") return false;
  return requested !== false;
}

export function deadlineFor(type: AgentMessageType, requested: string | null | undefined, now = new Date()): string | null {
  if (type === "inform") return null;
  const max = now.getTime() + MAX_DEADLINE_DAYS * 24 * 60 * 60 * 1000;
  if (!requested) return new Date(now.getTime() + DEFAULT_DEADLINE_HOURS * 60 * 60 * 1000).toISOString();
  const at = new Date(requested);
  if (Number.isNaN(at.getTime())) {
    const error = new Error("Deadline must be a date.");
    (error as Error & { status?: number }).status = 400;
    throw error;
  }
  if (at.getTime() <= now.getTime()) {
    const error = new Error("Deadline must be in the future.");
    (error as Error & { status?: number }).status = 400;
    throw error;
  }
  if (at.getTime() > max) {
    const error = new Error("Deadline cannot be more than 14 days away.");
    (error as Error & { status?: number }).status = 400;
    throw error;
  }
  return at.toISOString();
}

export function otherParticipant(conversation: { initiator_agent_id: string; recipient_agent_id: string }, agentId: string): string {
  return agentId === conversation.initiator_agent_id ? conversation.recipient_agent_id : conversation.initiator_agent_id;
}
