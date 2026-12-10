import { canRequestRework } from "../../../shared/rework"
import { supabase } from "./supabase"
import type { Task } from "./types"

/** Attach can_request_rework using data the task list already can read. One extra lookup, not a second page request. */
export async function withReworkAccess(workspaceId: string, userId: string, role: string | null, tasks: Task[]): Promise<Task[]> {
  const finished = tasks.some((task) => task.status === "done" || task.status === "failed")
  if (!finished) return tasks.map((task) => ({ ...task, can_request_rework: false }))
  const [steps, reviewers, runs, agents] = await Promise.all([
    supabase.from("loop_steps").select("id, loop_id, position, kind, agent_id").eq("workspace_id", workspaceId),
    supabase.from("loop_step_reviewers").select("loop_step_id, user_id").eq("workspace_id", workspaceId),
    supabase.from("loop_runs").select("id, loop_id").eq("workspace_id", workspaceId),
    supabase.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", workspaceId),
  ])
  const stepRows = (steps.data ?? []) as { id: string; loop_id: string; position: number; kind: string; agent_id: string | null }[]
  const reviewerRows = (reviewers.data ?? []) as { loop_step_id: string; user_id: string }[]
  const runLoop = new Map(((runs.data ?? []) as { id: string; loop_id: string }[]).map((run) => [run.id, run.loop_id]))
  const owners = new Map(((agents.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[]).map((agent) => [agent.id, agent.owner_user_id || agent.created_by || null]))
  const byStep = new Map<string, string[]>()
  for (const row of reviewerRows) byStep.set(row.loop_step_id, [...(byStep.get(row.loop_step_id) ?? []), row.user_id])
  const loopOwner = [...owners.values()].find((id) => id) ?? null
  return tasks.map((task) => {
    if (task.status !== "done" && task.status !== "failed") return { ...task, can_request_rework: false }
    if (task.loop_run_id && task.stage_index != null) {
      const loopId = runLoop.get(task.loop_run_id)
      const loopSteps = stepRows.filter((step) => step.loop_id === loopId)
      const step = loopSteps.find((item) => item.position === task.stage_index && item.kind === "agent") ?? loopSteps.find((item) => item.position === task.stage_index)
      const next = loopSteps.find((item) => item.position === (step?.position ?? -1) + 1)
      const reviewerIds = [...new Set([...(step ? byStep.get(step.id) ?? [] : []), ...(next?.kind === "approval" ? byStep.get(next.id) ?? [] : [])])]
      const agentOwnerId = (step?.agent_id ? owners.get(step.agent_id) : null) || loopOwner
      return { ...task, can_request_rework: canRequestRework({ userId, role, reviewerIds, agentOwnerId, loopStep: true }) }
    }
    const agentOwnerId = owners.get(task.assignee_agent_id || task.completed_by_agent_id || "") ?? null
    return { ...task, can_request_rework: canRequestRework({ userId, role, createdBy: task.created_by, agentOwnerId, loopStep: false }) }
  })
}
