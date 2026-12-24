import { listPickFromSpec } from "../../shared/list-select.js";
import { asKind, normalizeContact, normalizeSpec, type ContactDraft, type ContactHandoff, type ContactItemError, type NormalizedContact } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { assertCanDecideOutput } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";
import type { Agent, Task } from "./types.js";

export interface StoredContact {
  id: string;
  workspace_id: string;
  loop_id: string | null;
  loop_run_id: string | null;
  task_id: string;
  email: string;
  name: string;
  company: string | null;
  role: string | null;
  url: string | null;
  about: string | null;
  fit_reason: string | null;
  sources: string[];
  decision: "accepted" | "rejected" | null;
  decision_note: string | null;
  outcome: "done" | "failed" | null;
  outcome_note: string | null;
}

function asContact(row: Record<string, unknown>): StoredContact {
  const sources = Array.isArray(row.sources) ? row.sources.filter((item): item is string => typeof item === "string") : [];
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    loop_id: row.loop_id ? String(row.loop_id) : null,
    loop_run_id: row.loop_run_id ? String(row.loop_run_id) : null,
    task_id: String(row.task_id),
    email: String(row.email),
    name: String(row.name),
    company: (row.company as string | null) ?? null,
    role: (row.role as string | null) ?? null,
    url: (row.url as string | null) ?? null,
    about: (row.about as string | null) ?? null,
    fit_reason: (row.fit_reason as string | null) ?? null,
    sources,
    decision: row.decision === "accepted" || row.decision === "rejected" ? row.decision : null,
    decision_note: (row.decision_note as string | null) ?? null,
    outcome: row.outcome === "done" || row.outcome === "failed" ? row.outcome : null,
    outcome_note: (row.outcome_note as string | null) ?? null,
  };
}

export function toHandoff(contact: StoredContact): ContactHandoff {
  return {
    id: contact.id,
    name: contact.name,
    email: contact.email,
    company: contact.company,
    role: contact.role,
    url: contact.url,
    about: contact.about,
    fit_reason: contact.fit_reason,
    sources: contact.sources,
    outcome: contact.outcome,
    outcome_note: contact.outcome_note,
  };
}

async function contactsForRun(workspaceId: string, runId: string): Promise<StoredContact[]> {
  const listed = await db.from("loop_contacts").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Record<string, unknown>[]).map(asContact);
}

function collectContacts(raws: ContactDraft[]) {
  if (!raws.length) throw new HubError("An empty contact list is rejected.", 400);
  if (raws.length > 50) throw new HubError("A contact list can have at most 50 people.", 400);
  const errors: ContactItemError[] = [];
  const accepted: { index: number; contact: NormalizedContact }[] = [];
  const seen = new Set<string>();
  raws.forEach((raw, index) => {
    const parsed = normalizeContact(raw, index);
    if ("error" in parsed) {
      errors.push(parsed.error);
      return;
    }
    if (seen.has(parsed.contact.email)) {
      errors.push({ index, email: parsed.contact.email, message: "This email is already in this list." });
      return;
    }
    seen.add(parsed.contact.email);
    accepted.push({ index, contact: parsed.contact });
  });
  return { errors, accepted };
}

async function heldContactsTask(agent: Agent, taskId: string): Promise<Task> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed" || task.expected_output !== "contacts") {
    throw new HubError("You can send contacts only for the contacts task you hold", 403);
  }
  return task;
}

export async function putTaskContacts(
  agent: Agent,
  input: { task_id: string; contacts: ContactDraft[] },
) {
  const task = await heldContactsTask(agent, input.task_id);
  if (task.loop_run_id) throw new HubError("This is a loop step. Send the people with put_loop_contacts.", 400);
  const { errors, accepted } = collectContacts(input.contacts);
  const existing = await listTaskContacts(agent.workspace_id!, task.id);
  const byEmail = new Map(existing.map((contact) => [contact.email, contact]));
  const stored: StoredContact[] = [];
  for (const item of accepted) {
    if (byEmail.has(item.contact.email)) {
      errors.push({ index: item.index, email: item.contact.email, message: "This email is already on this task." });
      continue;
    }
    const inserted = await db
      .from("loop_contacts")
      .insert({
        workspace_id: agent.workspace_id,
        loop_id: null,
        loop_run_id: null,
        task_id: task.id,
        email: item.contact.email,
        name: item.contact.name,
        company: item.contact.company,
        role: item.contact.role,
        url: item.contact.url,
        about: item.contact.about,
        fit_reason: item.contact.fit_reason,
        sources: item.contact.sources,
        decision: null,
      })
      .select("*")
      .single();
    if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the contacts", 500);
    const row = asContact(inserted.data as Record<string, unknown>);
    byEmail.set(row.email, row);
    stored.push(row);
  }
  if (!stored.length) {
    throw new HubError(errors.map((error) => `${error.index + 1}. ${error.email || "contact"}: ${error.message}`).join("\n") || "No contacts were saved.", 400);
  }
  return { task_id: task.id, stored: stored.length, contacts: stored.map(toHandoff), errors };
}

export async function putLoopContacts(
  agent: Agent,
  input: { task_id: string; contacts: ContactDraft[] },
) {
  const task = await heldContactsTask(agent, input.task_id);
  if (!task.loop_run_id) throw new HubError("This task is not a loop step. Send the people with put_task_contacts.", 400);
  const { errors, accepted } = collectContacts(input.contacts);
  const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (run.error) throw new HubError(run.error.message, 500);
  const loopId = (run.data as { loop_id?: string } | null)?.loop_id;
  if (!loopId) throw new HubError("You can send contacts only for the contacts step you hold", 403);

  const existing = await contactsForRun(agent.workspace_id!, task.loop_run_id);
  const byEmail = new Map(existing.map((contact) => [contact.email, contact]));
  const stored: StoredContact[] = [];
  for (const item of accepted) {
    const prior = byEmail.get(item.contact.email);
    if (prior) {
      errors.push({ index: item.index, email: item.contact.email, message: "This email is already in this run." });
      continue;
    }
    const inserted = await db
      .from("loop_contacts")
      .insert({
        workspace_id: agent.workspace_id,
        loop_id: loopId,
        loop_run_id: task.loop_run_id,
        task_id: task.id,
        email: item.contact.email,
        name: item.contact.name,
        company: item.contact.company,
        role: item.contact.role,
        url: item.contact.url,
        about: item.contact.about,
        fit_reason: item.contact.fit_reason,
        sources: item.contact.sources,
        decision: null,
      })
      .select("*")
      .single();
    if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the contacts", 500);
    const row = asContact(inserted.data as Record<string, unknown>);
    byEmail.set(row.email, row);
    stored.push(row);
  }
  if (!stored.length) {
    throw new HubError(errors.map((error) => `${error.index + 1}. ${error.email || "contact"}: ${error.message}`).join("\n") || "No contacts were saved.", 400);
  }
  return { task_id: task.id, stored: stored.length, contacts: stored.map(toHandoff), errors };
}

export async function listTaskContacts(workspaceId: string, taskId: string): Promise<StoredContact[]> {
  const listed = await db.from("loop_contacts").select("*").eq("workspace_id", workspaceId).eq("task_id", taskId).order("created_at");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Record<string, unknown>[]).map(asContact);
}

export async function acceptedContactsForRun(workspaceId: string, runId: string): Promise<ContactHandoff[]> {
  const rows = await contactsForRun(workspaceId, runId);
  return rows.filter((contact) => contact.decision === "accepted").map(toHandoff);
}

export async function saveContactDecisions(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  decisions: { id: string; decision: "accepted" | "rejected"; note?: string }[];
  continue?: boolean;
}) {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanDecideOutput(input.userId, input.workspaceId, input.taskId);
  const rows = await listTaskContacts(input.workspaceId, input.taskId);
  if (!rows.length) throw new HubError("This step has no contacts yet", 404);
  const task = await db.from("tasks").select("expected_output, output_spec").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const pick = listPickFromSpec(normalizeSpec(asKind((task.data as { expected_output?: string | null } | null)?.expected_output), (task.data as { output_spec?: unknown } | null)?.output_spec));
  if (pick === "vote") throw new HubError("This step is a vote. Rank the contacts instead of accepting them one by one.", 409);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const now = new Date().toISOString();
  for (const decision of input.decisions) {
    const row = byId.get(decision.id);
    if (!row) throw new HubError("One of those contacts is not on this step", 404);
    if (decision.decision !== "accepted" && decision.decision !== "rejected") throw new HubError("Accept or reject each contact", 400);
    const note = decision.note?.trim().slice(0, 2000) || null;
    const saved = await db
      .from("loop_contacts")
      .update({ decision: decision.decision, decision_note: decision.decision === "rejected" ? note : null, decided_at: now })
      .eq("id", row.id)
      .eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    row.decision = decision.decision;
    row.decision_note = decision.decision === "rejected" ? note : null;
    if (pick === "single" && decision.decision === "accepted") {
      for (const other of rows) {
        if (other.id === row.id) continue;
        const cleared = await db.from("loop_contacts").update({ decision: "rejected", decision_note: null, decided_at: now }).eq("id", other.id).eq("workspace_id", input.workspaceId);
        if (cleared.error) throw new HubError(cleared.error.message, 500);
        other.decision = "rejected";
        other.decision_note = null;
      }
    }
  }
  if (input.continue) {
    for (const row of rows) {
      if (row.decision) continue;
      const saved = await db
        .from("loop_contacts")
        .update({ decision: "rejected", decision_note: null, decided_at: now })
        .eq("id", row.id)
        .eq("workspace_id", input.workspaceId);
      if (saved.error) throw new HubError(saved.error.message, 500);
      row.decision = "rejected";
    }
  }
  const accepted = rows.filter((row) => row.decision === "accepted").length;
  const rejected = rows.filter((row) => row.decision === "rejected").length;
  const pending = rows.filter((row) => !row.decision).length;
  return { accepted, rejected, pending, ready: pending === 0, contacts: rows.map(toHandoff) };
}

export async function assertContactsDecided(workspaceId: string, taskId: string): Promise<void> {
  const rows = await listTaskContacts(workspaceId, taskId);
  if (!rows.length) throw new HubError("This step needs contacts. Send them with put_loop_contacts, or call release_task with a reason.", 409);
  if (rows.some((row) => !row.decision)) throw new HubError("Decide every contact, or continue and treat the rest as rejected.", 409);
  const task = await db.from("tasks").select("expected_output, output_spec").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const pick = listPickFromSpec(normalizeSpec(asKind((task.data as { expected_output?: string | null } | null)?.expected_output), (task.data as { output_spec?: unknown } | null)?.output_spec));
  if (pick === "single" && rows.filter((row) => row.decision === "accepted").length !== 1) throw new HubError("This step allows one contact.", 409);
}

export async function recordContactOutcome(
  agent: Agent,
  input: { task_id: string; contact_id: string; outcome: "done" | "failed"; note?: string },
) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const held = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (held.error) throw new HubError(held.error.message, 500);
  const task = held.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed") {
    throw new HubError("You can update a contact only on the task you hold", 403);
  }
  const found = task.loop_run_id
    ? await db.from("loop_contacts").select("*").eq("id", input.contact_id).eq("workspace_id", agent.workspace_id).eq("loop_run_id", task.loop_run_id).maybeSingle()
    : await db.from("loop_contacts").select("*").eq("id", input.contact_id).eq("workspace_id", agent.workspace_id).eq("task_id", task.id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const contact = found.data ? asContact(found.data as Record<string, unknown>) : null;
  if (!contact || contact.decision !== "accepted") throw new HubError("That contact was not accepted for this run", 404);
  if (input.outcome !== "done" && input.outcome !== "failed") throw new HubError("Mark the contact done or failed", 400);
  const note = input.note?.trim().slice(0, 2000) || null;
  const saved = await db
    .from("loop_contacts")
    .update({ outcome: input.outcome, outcome_note: note, outcome_at: new Date().toISOString(), outcome_agent_id: agent.id })
    .eq("id", contact.id)
    .eq("workspace_id", agent.workspace_id)
    .select("*")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the contact", 500);
  return toHandoff(asContact(saved.data as Record<string, unknown>));
}
