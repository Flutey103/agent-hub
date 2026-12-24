import { cleanInboxSummary } from "../../shared/inbox-summary.js";
import { listPickFromSpec } from "../../shared/list-select.js";
import {
  asKind,
  emailDraftStatus,
  normalizeEmailDraft,
  normalizeSpec,
  type EmailAddress,
  type EmailDraft,
  type EmailHandoff,
  type EmailItemError,
  type NormalizedEmail,
} from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { assertCanDecideOutput } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";
import type { Agent, Task } from "./types.js";

interface StoredEmail {
  id: string;
  workspace_id: string;
  loop_id: string | null;
  loop_run_id: string | null;
  task_id: string;
  to_name: string;
  to_email: string;
  cc: EmailAddress[];
  subject: string;
  body: string;
  in_reply_to: string | null;
  reason: string | null;
  final_to_name: string | null;
  final_to_email: string | null;
  final_cc: EmailAddress[] | null;
  final_subject: string | null;
  final_body: string | null;
  final_in_reply_to: string | null;
  decision: "accepted" | "rejected" | null;
  decision_note: string | null;
  send_status: "sent" | "failed" | null;
  provider: "gmail" | "outlook" | null;
  provider_message_id: string | null;
  send_note: string | null;
}

function addresses(value: unknown): EmailAddress[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { name?: unknown; email?: unknown };
    const email = typeof row.email === "string" ? row.email : "";
    if (!email) return [];
    return [{ name: typeof row.name === "string" && row.name ? row.name : null, email }];
  });
}

function asEmail(row: Record<string, unknown>): StoredEmail {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    loop_id: row.loop_id ? String(row.loop_id) : null,
    loop_run_id: row.loop_run_id ? String(row.loop_run_id) : null,
    task_id: String(row.task_id),
    to_name: String(row.to_name),
    to_email: String(row.to_email),
    cc: addresses(row.cc),
    subject: String(row.subject),
    body: String(row.body),
    in_reply_to: (row.in_reply_to as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    final_to_name: (row.final_to_name as string | null) ?? null,
    final_to_email: (row.final_to_email as string | null) ?? null,
    final_cc: row.final_cc == null ? null : addresses(row.final_cc),
    final_subject: (row.final_subject as string | null) ?? null,
    final_body: (row.final_body as string | null) ?? null,
    final_in_reply_to: (row.final_in_reply_to as string | null) ?? null,
    decision: row.decision === "accepted" || row.decision === "rejected" ? row.decision : null,
    decision_note: (row.decision_note as string | null) ?? null,
    send_status: row.send_status === "sent" || row.send_status === "failed" ? row.send_status : null,
    provider: row.provider === "gmail" || row.provider === "outlook" ? row.provider : null,
    provider_message_id: (row.provider_message_id as string | null) ?? null,
    send_note: (row.send_note as string | null) ?? null,
  };
}

export function presentEmailRow(row: Record<string, unknown>): EmailHandoff {
  return shown(asEmail(row));
}

function shown(row: StoredEmail): EmailHandoff {
  const approved = row.decision === "accepted" && row.final_subject;
  return {
    id: row.id,
    to_name: approved ? row.final_to_name || row.to_name : row.to_name,
    to_email: approved ? row.final_to_email || row.to_email : row.to_email,
    cc: approved ? row.final_cc || row.cc : row.cc,
    subject: approved ? row.final_subject || row.subject : row.subject,
    body: approved ? row.final_body || row.body : row.body,
    in_reply_to: approved ? row.final_in_reply_to ?? row.in_reply_to : row.in_reply_to,
    reason: row.reason,
    status: emailDraftStatus(row),
    provider: row.provider,
    provider_message_id: row.provider_message_id,
    send_note: row.send_note,
  };
}

function collectDrafts(raws: EmailDraft[]) {
  if (!raws.length) throw new HubError("An empty email list is rejected.", 400);
  if (raws.length > 25) throw new HubError("An email list can have at most 25 drafts.", 400);
  const errors: EmailItemError[] = [];
  const accepted: { index: number; draft: NormalizedEmail }[] = [];
  const seen = new Set<string>();
  raws.forEach((raw, index) => {
    const parsed = normalizeEmailDraft(raw, index);
    if ("error" in parsed) {
      errors.push(parsed.error);
      return;
    }
    const key = `${parsed.draft.to_email}\n${parsed.draft.subject.toLowerCase()}`;
    if (seen.has(key)) {
      errors.push({ index, email: parsed.draft.to_email, message: "This recipient and subject are already in this list." });
      return;
    }
    seen.add(key);
    accepted.push({ index, draft: parsed.draft });
  });
  return { errors, accepted };
}

async function heldTask(agent: Agent, taskId: string): Promise<Task> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed") {
    throw new HubError("You can work with email drafts only on the task you hold", 403);
  }
  return task;
}

async function emailsForTask(workspaceId: string, taskId: string): Promise<StoredEmail[]> {
  const listed = await db.from("loop_emails").select("*").eq("workspace_id", workspaceId).eq("task_id", taskId).order("created_at");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Record<string, unknown>[]).map(asEmail);
}

async function emailsForRun(workspaceId: string, runId: string): Promise<StoredEmail[]> {
  const listed = await db.from("loop_emails").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId).order("created_at");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Record<string, unknown>[]).map(asEmail);
}

function sameDraft(left: StoredEmail, draft: NormalizedEmail): boolean {
  return left.to_email === draft.to_email && left.subject.toLowerCase() === draft.subject.toLowerCase();
}

function readInboxSummary(value: unknown): string | null {
  try {
    return cleanInboxSummary(value);
  } catch (error) {
    throw new HubError(error instanceof Error ? error.message : "The inbox summary is not valid", 400);
  }
}

async function storeDrafts(agent: Agent, task: Task, drafts: EmailDraft[], loopId: string | null, inboxSummary: string | null) {
  const { errors, accepted } = collectDrafts(drafts);
  const existing = task.loop_run_id ? await emailsForRun(agent.workspace_id!, task.loop_run_id) : await emailsForTask(agent.workspace_id!, task.id);
  const stored: StoredEmail[] = [];
  for (const item of accepted) {
    if (existing.some((row) => sameDraft(row, item.draft))) {
      errors.push({ index: item.index, email: item.draft.to_email, message: "This recipient and subject are already on this step." });
      continue;
    }
    const inserted = await db.from("loop_emails").insert({
      workspace_id: agent.workspace_id,
      loop_id: loopId,
      loop_run_id: task.loop_run_id,
      task_id: task.id,
      to_name: item.draft.to_name,
      to_email: item.draft.to_email,
      cc: item.draft.cc,
      subject: item.draft.subject,
      body: item.draft.body,
      in_reply_to: item.draft.in_reply_to,
      reason: item.draft.reason,
      decision: null,
    }).select("*").single();
    if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the email drafts", 500);
    const row = asEmail(inserted.data as Record<string, unknown>);
    existing.push(row);
    stored.push(row);
  }
  if (!stored.length) {
    throw new HubError(errors.map((error) => `${error.index + 1}. ${error.email || "draft"}: ${error.message}`).join("\n") || "No email drafts were saved.", 400);
  }
  if (inboxSummary) {
    const noted = await db.from("tasks").update({ inbox_summary: inboxSummary }).eq("id", task.id).eq("workspace_id", agent.workspace_id);
    if (noted.error) throw new HubError(noted.error.message, 500);
  }
  return { task_id: task.id, stored: stored.length, emails: stored.map(shown), errors, inbox_summary: inboxSummary };
}

export async function putTaskEmails(agent: Agent, input: { task_id: string; emails: EmailDraft[]; inbox_summary?: string | null }) {
  const task = await heldTask(agent, input.task_id);
  if (task.loop_run_id) throw new HubError("This is a loop step. Send the drafts with put_loop_emails.", 400);
  if (task.expected_output !== "emails") throw new HubError("You can send email drafts only for the emails task you hold", 403);
  return storeDrafts(agent, task, input.emails, null, readInboxSummary(input.inbox_summary));
}

export async function putLoopEmails(agent: Agent, input: { task_id: string; emails: EmailDraft[]; inbox_summary?: string | null }) {
  const task = await heldTask(agent, input.task_id);
  if (!task.loop_run_id) throw new HubError("This task is not a loop step. Send the drafts with put_task_emails.", 400);
  if (task.expected_output !== "emails") throw new HubError("You can send email drafts only for the emails step you hold", 403);
  const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (run.error) throw new HubError(run.error.message, 500);
  const loopId = (run.data as { loop_id?: string } | null)?.loop_id;
  if (!loopId) throw new HubError("You can send email drafts only for the emails step you hold", 403);
  return storeDrafts(agent, task, input.emails, loopId, readInboxSummary(input.inbox_summary));
}

export async function listTaskEmails(workspaceId: string, taskId: string): Promise<EmailHandoff[]> {
  return (await emailsForTask(workspaceId, taskId)).map(shown);
}

export async function approvedEmailsForRun(workspaceId: string, runId: string): Promise<EmailHandoff[]> {
  return (await emailsForRun(workspaceId, runId)).filter((row) => row.decision === "accepted").map(shown);
}

export interface EmailDecision {
  id: string;
  decision: "accepted" | "rejected";
  note?: string;
  to_name?: string;
  to_email?: string;
  cc?: EmailAddress[];
  subject?: string;
  body?: string;
  in_reply_to?: string | null;
}

export async function saveEmailDecisions(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  decisions: EmailDecision[];
  continue?: boolean;
}) {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanDecideOutput(input.userId, input.workspaceId, input.taskId);
  const rows = await emailsForTask(input.workspaceId, input.taskId);
  if (!rows.length) throw new HubError("This step has no email drafts yet", 404);
  const task = await db.from("tasks").select("expected_output, output_spec").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const pick = listPickFromSpec(normalizeSpec(asKind((task.data as { expected_output?: string | null } | null)?.expected_output), (task.data as { output_spec?: unknown } | null)?.output_spec));
  if (pick === "vote") throw new HubError("This step is a vote. Rank the drafts instead of approving them one by one.", 409);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const now = new Date().toISOString();
  for (const decision of input.decisions) {
    const row = byId.get(decision.id);
    if (!row) throw new HubError("One of those drafts is not on this step", 404);
    if (row.send_status === "sent") throw new HubError("That draft was already sent.", 409);
    if (decision.decision !== "accepted" && decision.decision !== "rejected") throw new HubError("Approve or reject each draft", 400);
    const note = decision.note?.trim().slice(0, 2000) || null;
    const patch = decision.decision === "accepted"
      ? finalPatch(row, decision)
      : { decision: "rejected", decision_note: note, decided_at: now, final_to_name: null, final_to_email: null, final_cc: null, final_subject: null, final_body: null, final_in_reply_to: null };
    const saved = await db.from("loop_emails").update(patch).eq("id", row.id).eq("workspace_id", input.workspaceId).select("*").single();
    if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not save the draft", 500);
    const next = asEmail(saved.data as Record<string, unknown>);
    Object.assign(row, next);
    if (pick === "single" && decision.decision === "accepted") {
      for (const other of rows) {
        if (other.id === row.id || other.send_status === "sent") continue;
        const cleared = await db.from("loop_emails").update({ decision: "rejected", decision_note: null, decided_at: now }).eq("id", other.id).eq("workspace_id", input.workspaceId).select("*").single();
        if (cleared.error || !cleared.data) throw new HubError(cleared.error?.message ?? "Could not save the draft", 500);
        Object.assign(other, asEmail(cleared.data as Record<string, unknown>));
      }
    }
  }
  if (input.continue) {
    for (const row of rows) {
      if (row.decision || row.send_status === "sent") continue;
      const saved = await db.from("loop_emails").update({ decision: "rejected", decision_note: null, decided_at: now }).eq("id", row.id).eq("workspace_id", input.workspaceId);
      if (saved.error) throw new HubError(saved.error.message, 500);
      row.decision = "rejected";
    }
  }
  const accepted = rows.filter((row) => row.decision === "accepted").length;
  const rejected = rows.filter((row) => row.decision === "rejected").length;
  const pending = rows.filter((row) => !row.decision).length;
  return { accepted, rejected, pending, ready: pending === 0, emails: rows.map(shown) };
}

function finalPatch(row: StoredEmail, decision: EmailDecision) {
  const parsed = normalizeEmailDraft({
    to_name: decision.to_name ?? row.to_name,
    to_email: decision.to_email ?? row.to_email,
    cc: decision.cc ?? row.cc,
    subject: decision.subject ?? row.subject,
    body: decision.body ?? row.body,
    in_reply_to: decision.in_reply_to === undefined ? row.in_reply_to : decision.in_reply_to,
    reason: row.reason,
  }, 0);
  if ("error" in parsed) throw new HubError(parsed.error.message, 400);
  return {
    decision: "accepted" as const,
    decision_note: null,
    decided_at: new Date().toISOString(),
    final_to_name: parsed.draft.to_name,
    final_to_email: parsed.draft.to_email,
    final_cc: parsed.draft.cc,
    final_subject: parsed.draft.subject,
    final_body: parsed.draft.body,
    final_in_reply_to: parsed.draft.in_reply_to,
  };
}

export async function assertEmailsDecided(workspaceId: string, taskId: string): Promise<void> {
  const rows = await emailsForTask(workspaceId, taskId);
  if (!rows.length) throw new HubError("This step needs email drafts. Send them with put_loop_emails, or call release_task with a reason.", 409);
  if (rows.some((row) => !row.decision)) throw new HubError("Decide every email draft, or continue and treat the rest as rejected.", 409);
  const task = await db.from("tasks").select("expected_output, output_spec").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const pick = listPickFromSpec(normalizeSpec(asKind((task.data as { expected_output?: string | null } | null)?.expected_output), (task.data as { output_spec?: unknown } | null)?.output_spec));
  if (pick === "single" && rows.filter((row) => row.decision === "accepted").length !== 1) throw new HubError("This step allows one email draft.", 409);
}

/** Approved drafts that have not been sent. Pending and rejected drafts are never included. */
export async function listApprovedEmails(agent: Agent, taskId: string) {
  const task = await heldTask(agent, taskId);
  const rows = task.loop_run_id ? await emailsForRun(agent.workspace_id!, task.loop_run_id) : await emailsForTask(agent.workspace_id!, task.id);
  const emails = rows.filter((row) => row.decision === "accepted" && row.send_status !== "sent").map(shown);
  return {
    task_id: task.id,
    emails,
    note: "Send each draft from your own Gmail or Outlook account. Use the to, cc, subject, body, and thread reference exactly. Agent Hub does not send email. Then call record_email_send.",
  };
}

export async function recordEmailSend(agent: Agent, input: {
  task_id: string;
  email_id: string;
  outcome: "sent" | "failed";
  provider?: "gmail" | "outlook" | null;
  provider_message_id?: string | null;
  note?: string;
}) {
  const task = await heldTask(agent, input.task_id);
  const found = await db.from("loop_emails").select("*").eq("id", input.email_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data ? asEmail(found.data as Record<string, unknown>) : null;
  if (!row) throw new HubError("Not found", 404);
  const inScope = task.loop_run_id ? row.loop_run_id === task.loop_run_id : row.task_id === task.id;
  if (!inScope) throw new HubError("Not found", 404);
  if (row.decision !== "accepted") throw new HubError("That draft has not been approved. Send only approved drafts, and send the approved text.", 403);
  if (input.outcome !== "sent" && input.outcome !== "failed") throw new HubError("Mark the draft sent or failed", 400);
  if (input.outcome === "sent" && input.provider !== "gmail" && input.provider !== "outlook") {
    throw new HubError("Say whether you sent it from Gmail or Outlook.", 400);
  }
  if (input.outcome === "failed" && !input.note?.trim()) throw new HubError("Say why the draft was not sent.", 400);
  const saved = await db.from("loop_emails").update({
    send_status: input.outcome,
    provider: input.provider === "gmail" || input.provider === "outlook" ? input.provider : null,
    provider_message_id: input.provider_message_id?.trim().slice(0, 500) || null,
    send_note: input.note?.trim().slice(0, 2000) || null,
    sent_at: new Date().toISOString(),
    sent_by_agent: agent.id,
  }).eq("id", row.id).eq("workspace_id", agent.workspace_id).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the draft", 500);
  return shown(asEmail(saved.data as Record<string, unknown>));
}
