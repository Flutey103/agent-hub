import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { REALTIME_INVALIDATE_MS } from "../../../shared/live-refresh"
import { demoActivity, demoAgents, demoApprovals, demoArtifacts, demoBoardEvents, demoBoardFiles, demoBoardTasks, demoCapabilitySnapshots, demoCheckIns, demoDesignSystems, demoFacts, demoFileComments, demoKnowledgeAssociations, demoKnowledgeBodies, demoKnowledgeDocuments, demoLoopSteps, demoLoops, demoMembers, demoNotes, demoReworks, demoRuns, demoServiceEvents, demoServiceNotices, demoSystemTasks, demoTaskContacts, demoTasks, demoToolCalls, demoUseApprovals } from "./demo-data"
import type { ApprovalView } from "../../../shared/approval-display"
import { serverSend } from "./api"
import { supabase } from "./supabase"
import type { ServiceEvent } from "../../../shared/service-flag"
import type { ActivityRow, Agent, Artifact, BoardTask, Fact, HandoffNote, Loop, LoopRun, Member, Task, ToolCall } from "./types"
import type { BoardMetricEvent } from "../../../shared/board-metrics"
import { withReworkAccess } from "./rework-access"
import { useWorkspace } from "./workspace"

async function rows<T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []) as T[]
}

function inDemoWorkspace(workspaceId: string) {
  return workspaceId === "ws-north"
}

const AGENT_COLUMNS = "id,slug,name,provider,model,mode,capabilities,system_prompt,is_active,last_seen_at,last_check_in_at,check_in_kind,check_in_time,check_in_timezone,check_in_cron,check_in_set_at,workspace_id,has_api_key,oauth_client_id,created_by,owner_user_id,avatar_url,avatar_source,icon_key,client_uri,logo_uri,website_url,connection_key,identity_id"

export function useAgents() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["agents", workspaceId, demo],
    queryFn: () => (demo ? (inDemoWorkspace(workspaceId) ? demoAgents : []) : rows<Agent>(supabase.from("agents").select(AGENT_COLUMNS).eq("workspace_id", workspaceId).order("name"))),
  })
}

/** Names and owners for assignment. Omits credentials. */
export function useAgentDirectory() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["agent-directory", workspaceId, demo],
    queryFn: async () => {
      if (demo) {
        return inDemoWorkspace(workspaceId)
          ? demoAgents.map((agent) => ({
              ...agent,
              owner_user_id: agent.owner_user_id ?? agent.created_by ?? null,
              owner_name: (agent.owner_user_id ?? agent.created_by) === "user-sam" ? "Sam Rivera" : "Jordan Lee",
            }))
          : []
      }
      const body = await serverSend<{ agents: Agent[] }>("GET", `/workspaces/${workspaceId}/agent-directory`)
      return body.agents
    },
  })
}

export function useAgentUseApprovals() {
  const { workspaceId, demo, userId } = useWorkspace()
  return useQuery({
    queryKey: ["agent-use-approvals", workspaceId, demo, userId],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoUseApprovals : []
      const body = await serverSend<{ approvals: ApprovalView[] }>("GET", `/workspaces/${workspaceId}/agent-use-approvals`)
      return body.approvals
    },
  })
}

function demoBoardAsTasks(rows: BoardTask[]): Task[] {
  return rows.map((task) => {
    const kept = Boolean(task.assignee_user_id) && !task.assignee_agent_id
    const status = (
      task.status === "inbox" ? "queued"
      : task.status === "assigned" ? (kept ? "awaiting_human" : "queued")
      : task.status === "in_progress" ? "claimed"
      : task.status === "in_review" ? "in_review"
      : task.status === "done" ? "done"
      : task.status === "dismissed" ? "cancelled"
      : "queued"
    ) as Task["status"]
    return {
      id: task.id,
      title: task.title,
      brief: task.details || task.title,
      acceptance_criteria: null,
      status,
      priority: 3,
      assignee_capability: null,
      assignee_agent_id: kept ? null : task.assignee_agent_id,
      is_human: kept || (task.status === "done" && task.completed_by === "human"),
      claimed_by: task.status === "in_progress" ? task.claimed_by : null,
      lease_expires_at: task.lease_expires_at ?? null,
      abandoned_count: task.abandoned_count ?? 0,
      last_abandoned_at: task.last_abandoned_at ?? null,
      last_abandoned_by: task.last_abandoned_by ?? null,
      claim_count: task.claim_count ?? 0,
      scheduled_for: null,
      due_at: task.due_at,
      parent_task_id: null,
      loop_run_id: null,
      stage_index: null,
      review_by_capability: null,
      requires_review: task.requires_review === true || task.status === "in_review",
      input_artifact_ids: [],
      output_artifact_ids: [],
      result_summary: task.result_note,
      created_at: task.created_at,
      updated_at: task.updated_at,
      completed_at: task.completed_at,
      completed_by_agent_id: task.completed_by === "agent" ? task.assignee_agent_id : null,
    }
  })
}

export function useTasks() {
  const { workspaceId, demo, userId, workspace } = useWorkspace()
  return useQuery({
    queryKey: ["tasks", workspaceId, demo, userId],
    queryFn: async () => {
      const tasks = demo
        ? inDemoWorkspace(workspaceId)
          ? [...demoTasks, ...demoBoardAsTasks(demoBoardTasks)]
          : []
        : await rows<Task>(supabase.from("tasks").select("*").eq("workspace_id", workspaceId).order("priority").order("created_at", { ascending: false }).limit(500))
      if (demo) return tasks.map((task) => ({ ...task, can_request_rework: task.status === "done" || task.status === "failed" }))
      if (!userId) return tasks
      return withReworkAccess(workspaceId, userId, workspace.role, tasks)
    },
  })
}

export function useBoardTasks() {
  const { workspaceId, demo, userId } = useWorkspace()
  return useQuery({
    queryKey: ["board", workspaceId, demo, userId],
    enabled: Boolean(userId),
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoBoardTasks.filter((task) => task.owner_user_id === userId)
          : []
        : rows<BoardTask>(supabase.from("board_tasks").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500)),
  })
}

export interface WorkFile {
  id: string
  name: string
  boardTaskId?: string | null
  loopRunId?: string | null
}

export interface WorkSignals {
  files: WorkFile[]
  comments: { fileId: string; root: boolean }[]
}

export function useWorkSignals() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["work-signals", workspaceId, demo],
    queryFn: async (): Promise<WorkSignals> => {
      if (demo) {
        if (!inDemoWorkspace(workspaceId)) return { files: [], comments: [] }
        const approvalFiles = demoApprovals.flatMap((approval) =>
          (approval.files ?? []).map((file) => ({ id: file.id, name: file.name, loopRunId: approval.loop_run_id })),
        )
        return {
          files: [
            ...demoBoardFiles.map((file) => ({ id: file.id, name: file.name, boardTaskId: file.board_task_id })),
            ...approvalFiles,
          ],
          comments: demoFileComments.map((comment) => ({ fileId: comment.file_id, root: comment.parent_id == null })),
        }
      }
      const [boardFiles, loopFiles, comments] = await Promise.all([
        supabase.from("board_files").select("id, name, board_task_id").eq("workspace_id", workspaceId),
        supabase.from("loop_files").select("id, name, loop_run_id").eq("workspace_id", workspaceId),
        supabase.from("file_comments").select("id, loop_file_id, board_file_id, parent_id").eq("workspace_id", workspaceId),
      ])
      const files: WorkFile[] = [
        ...((boardFiles.data ?? []) as { id: string; name: string; board_task_id: string }[]).map((file) => ({ id: file.id, name: file.name, boardTaskId: file.board_task_id })),
        ...((loopFiles.data ?? []) as { id: string; name: string; loop_run_id: string }[]).map((file) => ({ id: file.id, name: file.name, loopRunId: file.loop_run_id })),
      ]
      return {
        files,
        comments: ((comments.data ?? []) as { loop_file_id: string | null; board_file_id: string | null; parent_id: string | null }[]).map((comment) => ({
          fileId: comment.loop_file_id ?? comment.board_file_id ?? "",
          root: comment.parent_id == null,
        })),
      }
    },
  })
}

export function useBoardEvents() {
  const { workspaceId, demo, userId } = useWorkspace()
  return useQuery({
    queryKey: ["board-events", workspaceId, demo, userId],
    enabled: Boolean(userId),
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoBoardEvents
          : []
        : rows<BoardMetricEvent>(
            supabase.from("board_task_events").select("event, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500),
          ),
  })
}

export function useTask(id: string | undefined) {
  const { workspaceId, demo, userId, workspace } = useWorkspace()
  return useQuery({
    queryKey: ["task", workspaceId, id, demo, userId],
    enabled: !!id,
    queryFn: async () => {
      if (demo) {
        const task = inDemoWorkspace(workspaceId) ? demoTasks.find((item) => item.id === id) : undefined
        if (!task) throw new Error("Task not found")
        return { ...task, can_request_rework: task.status === "done" || task.status === "failed" }
      }
      const { data, error } = await supabase.from("tasks").select("*").eq("workspace_id", workspaceId).eq("id", id!).single()
      if (error) throw new Error(error.message)
      const task = data as Task
      if (!userId) return task
      const [annotated] = await withReworkAccess(workspaceId, userId, workspace.role, [task])
      return annotated ?? task
    },
  })
}

export function useTaskContacts(taskId: string | undefined) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["task-contacts", workspaceId, taskId, demo],
    enabled: !!taskId,
    queryFn: async () => {
      if (demo) return { contacts: taskId === "task-contacts" && inDemoWorkspace(workspaceId) ? demoTaskContacts : [], canDecide: true }
      const body = await serverSend<{ contacts: typeof demoTaskContacts; can_decide?: boolean }>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/contacts`)
      return { contacts: body.contacts, canDecide: body.can_decide !== false }
    },
  })
}

export function useTaskEmails(taskId: string | undefined) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["task-emails", workspaceId, taskId, demo],
    enabled: !!taskId && !demo,
    queryFn: async () => {
      const body = await serverSend<{ emails: { id: string; to_name: string; to_email: string; subject: string; body: string }[]; can_decide?: boolean }>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/emails`)
      return { emails: body.emails, canDecide: body.can_decide !== false }
    },
  })
}

export function useHandoffNotes(taskId: string | undefined) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["handoff", workspaceId, taskId, demo],
    enabled: !!taskId,
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoNotes.filter((note) => note.task_id === taskId)
          : []
        : rows<HandoffNote>(supabase.from("handoff_notes").select("*").eq("workspace_id", workspaceId).eq("task_id", taskId!).order("created_at")),
  })
}

export function useKnowledgeLibrary() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["knowledge", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? { documents: demoKnowledgeDocuments, associations: demoKnowledgeAssociations } : { documents: [], associations: [] }
      return serverSend<{ documents: typeof demoKnowledgeDocuments; associations: typeof demoKnowledgeAssociations; folders?: { id: string; parent_id: string | null; name: string; owner_user_id: string | null; kind: string }[] }>("GET", `/workspaces/${workspaceId}/knowledge`)
    },
  })
}

export function useKnowledgeDocument(id?: string) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["knowledge-doc", workspaceId, id, demo],
    enabled: Boolean(id),
    queryFn: async () => {
      if (!id) return null
      if (demo) {
        const body = inDemoWorkspace(workspaceId) ? demoKnowledgeBodies[id] : undefined
        const document = demoKnowledgeDocuments.find((item) => item.id === id)
        if (!body || !document) return null
        return {
          document,
          version: body.versions.find((item) => item.status === "current") ?? body.versions[0],
          versions: body.versions,
          associations: demoKnowledgeAssociations.filter((item) => item.document_id === id),
        }
      }
      return serverSend<{
        document: (typeof demoKnowledgeDocuments)[number]
        version: (typeof demoKnowledgeBodies)[string]["versions"][number]
        versions: (typeof demoKnowledgeBodies)[string]["versions"]
        associations: typeof demoKnowledgeAssociations
      }>("GET", `/workspaces/${workspaceId}/knowledge/${id}`)
    },
  })
}

export function usePendingKnowledge() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["knowledge-pending", workspaceId, demo],
    queryFn: async () => {
      if (demo) {
        if (!inDemoWorkspace(workspaceId)) return []
        return demoKnowledgeDocuments.flatMap((document) => {
          const pending = demoKnowledgeBodies[document.id]?.versions.find((version) => version.status === "pending")
          if (!pending) return []
          const current = demoKnowledgeBodies[document.id]?.versions.find((version) => version.status === "current")
          return [{ id: pending.id, document_id: document.id, title: document.title, version: pending.version, summary: pending.summary, markdown: pending.markdown, previous: current?.markdown ?? "", created_by_agent: pending.created_by_agent, created_at: pending.created_at }]
        })
      }
      const result = await serverSend<{ versions: { id: string; document_id: string; title: string; version: number; summary: string; markdown: string; previous: string; created_by_agent: string | null; created_at: string }[] }>("GET", `/workspaces/${workspaceId}/knowledge/pending`)
      return result.versions
    },
  })
}

export function useDesignSystems() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["design-systems", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoDesignSystems : []
      const result = await serverSend<{ systems: typeof demoDesignSystems }>("GET", `/workspaces/${workspaceId}/design-systems`)
      return result.systems
    },
  })
}

export function useArtifactsByIds(ids: string[]) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["artifacts", workspaceId, ids, demo],
    enabled: ids.length > 0,
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoArtifacts.filter((artifact) => ids.includes(artifact.id))
          : []
        : rows<Artifact>(supabase.from("artifacts").select("*").eq("workspace_id", workspaceId).in("id", ids)),
  })
}

export function useFacts() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["facts", workspaceId, demo],
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoFacts
          : []
        : rows<Fact>(supabase.from("facts").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(300)),
  })
}

export function useLoops() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["loops", workspaceId, demo],
    refetchOnMount: true,
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoLoops.filter((loop) => !loop.archived_at)
          : []
        : rows<Loop>(supabase.from("loops").select("*").eq("workspace_id", workspaceId).is("archived_at", null).order("name")),
  })
}

export function useOpenApprovals() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["loop-approvals", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoApprovals : []
      const result = await serverSend<{ approvals: typeof demoApprovals }>("GET", `/workspaces/${workspaceId}/loop-approvals`)
      return result.approvals
    },
  })
}

export function useCapabilitySnapshots() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["capability-snapshots", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoCapabilitySnapshots : []
      const { data, error } = await supabase.from("agent_capability_snapshots").select("id, agent_id, payload, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100)
      if (error) return []
      return (data ?? []) as typeof demoCapabilitySnapshots
    },
  })
}

export function useSystemTasks() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["system-tasks", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoSystemTasks : []
      const { data, error } = await supabase.from("tasks").select("id, assignee_agent_id, system_kind, status, title").eq("workspace_id", workspaceId).in("status", ["queued", "claimed"]).not("system_kind", "is", null)
      if (error) return []
      return (data ?? []) as typeof demoSystemTasks
    },
  })
}

export function useServiceEvents() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["loop-service", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoServiceEvents : []
      const { data, error } = await supabase.from("loop_service_events").select("id, agent_id, loop_id, kind, slot_at, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(200)
      if (error) return []
      return (data ?? []) as ServiceEvent[]
    },
  })
}

export function useServiceNotices() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["service-notices", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoServiceNotices : []
      const { data, error } = await supabase.from("agent_service_notices").select("id, agent_id, kind, headline, body").eq("workspace_id", workspaceId).order("created_at", { ascending: false })
      if (error) return []
      return (data ?? []) as { id: string; agent_id: string; kind?: string; headline: string; body: string }[]
    },
  })
}

export function useLoopSteps() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["loop-steps", workspaceId, demo],
    refetchOnMount: true,
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoLoopSteps
          : []
        : rows<{ id: string; loop_id: string; position: number; kind: "agent" | "approval"; agent_id: string | null; title: string }>(
            supabase.from("loop_steps").select("id, loop_id, position, kind, agent_id, title").eq("workspace_id", workspaceId).order("position"),
          ),
  })
}

export function useLoopRuns() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["loop_runs", workspaceId, demo],
    refetchOnMount: true,
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoRuns
          : []
        : rows<LoopRun>(supabase.from("loop_runs").select("*").eq("workspace_id", workspaceId).order("started_at", { ascending: false }).limit(100)),
  })
}

export function useActivity(limit = 100) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["activity", workspaceId, limit, demo],
    queryFn: () =>
      demo
        ? inDemoWorkspace(workspaceId)
          ? demoActivity.slice(0, limit)
          : []
        : rows<ActivityRow>(supabase.from("activity").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(limit)),
  })
}

export function useAgentCheckIns() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["agent-check-ins", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoCheckIns : []
      return rows<{ id: string; agent_id: string; checked_in_at: string }>(
        supabase.from("agent_check_ins").select("id, agent_id, checked_in_at").eq("workspace_id", workspaceId).order("checked_in_at", { ascending: true }).limit(2000),
      )
    },
  })
}

export function useToolCalls(taskId?: string) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["tool_calls", workspaceId, taskId ?? "all", demo],
    queryFn: async () => {
      if (demo) {
        const all = inDemoWorkspace(workspaceId) ? demoToolCalls : []
        return taskId ? all.filter((call) => call.task_id === taskId) : all
      }
      let query = supabase.from("tool_calls").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(200)
      if (taskId) query = query.eq("task_id", taskId)
      return rows<ToolCall>(query)
    },
  })
}

export function useMembers() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["members", workspaceId, demo],
    queryFn: async () => {
      if (demo) return workspaceId === "ws-north" ? demoMembers : demoMembers.filter((member) => member.role === "owner")
      const { data, error } = await supabase.from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId)
      if (error) throw new Error(error.message)
      return (data ?? []) as Member[]
    },
  })
}

export function useApprovalHistory() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["approval-history", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoApprovals.map((row) => ({ id: row.id, agent_id: "agent-claude", status: row.status, created_at: agoSafe(row), resolved_at: row.status === "open" ? null : agoSafe(row) })) : []
      const { data, error } = await supabase.from("loop_approvals").select("id, agent_id, status, created_at, resolved_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500)
      if (error) return []
      return (data ?? []) as { id: string; agent_id: string | null; status: string; created_at: string; resolved_at: string | null }[]
    },
  })
}

function agoSafe(row: { created_at?: string }): string {
  return row.created_at ?? new Date().toISOString()
}

export function useReworkHistory() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["rework-history", workspaceId, demo],
    queryFn: async () => {
      if (demo) return inDemoWorkspace(workspaceId) ? demoReworks.map((row) => ({ id: row.id, agent_id: "agent-claude" as string | null, created_at: row.created_at })) : []
      const { data, error } = await supabase.from("loop_reworks").select("id, agent_id, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500)
      if (error) return []
      return (data ?? []) as { id: string; agent_id: string | null; created_at: string }[]
    },
  })
}

/** Invalidate task and activity queries when the database changes. */
export function useRealtime() {
  const qc = useQueryClient()
  const { workspaceId, demo } = useWorkspace()
  const pending = useRef(new Set<string>())
  const timer = useRef<number | null>(null)
  useEffect(() => {
    if (demo) return
    const flush = () => {
      timer.current = null
      const keys = [...pending.current]
      pending.current.clear()
      for (const key of keys) void qc.invalidateQueries({ queryKey: [key] })
    }
    const invalidate = (...keys: string[]) => {
      for (const key of keys) pending.current.add(key)
      if (timer.current != null) return
      timer.current = window.setTimeout(flush, REALTIME_INVALIDATE_MS)
    }
    const channel = supabase
      .channel(`hub-${workspaceId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("tasks", "task", "loop_runs", "loop-approvals", "loop-steps", "loop-detail", "inbox-summary")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "loop_runs", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("loop_runs", "tasks", "loop-detail")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "loop_approvals", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("loop-approvals", "tasks", "loop-detail", "inbox-summary")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "activity", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("activity")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "artifacts", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("artifacts")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "handoff_notes", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("handoff")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "facts", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("facts")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "tool_calls", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("tool_calls")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "loops", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("loops", "loop-detail")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "agents", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("agents")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "board_tasks", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("board")
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "board_task_events", filter: `workspace_id=eq.${workspaceId}` }, () => {
        invalidate("board-events")
      })
      .subscribe()
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current)
      pending.current.clear()
      void supabase.removeChannel(channel)
    }
  }, [qc, workspaceId, demo])
}
