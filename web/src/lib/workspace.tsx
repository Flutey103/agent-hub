import type { Session } from "@supabase/supabase-js"
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { workspaceSetupPhase, type WorkspaceHealState } from "../../../shared/workspace-setup"
import { demoEmail, demoUserId, demoWorkspaces } from "./demo-data"
import { supabase } from "./supabase"

export interface Workspace {
  id: string
  name: string
  slug: string
  role: "owner" | "admin" | "member"
}

interface WorkspaceContextValue {
  workspaceId: string
  workspace: Workspace
  workspaces: Workspace[]
  setWorkspaceId: (id: string) => void
  createWorkspace: (name: string) => Promise<void>
  renameWorkspace: (name: string) => Promise<void>
  demo: boolean
  basePath: string
  userId: string | null
  email: string | null
  displayName: string | null
  avatarUrl: string | null
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)
export const WORKSPACE_STORAGE_KEY = "agent-hub.workspaceId"
const STORAGE_KEY = WORKSPACE_STORAGE_KEY

export function InviteOnlyScreen({ title = "Invite only", message }: { title?: string; message?: string }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-md space-y-3 rounded-lg border p-6">
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{message ?? "You have an invite waiting. Open the link in that email to join the workspace."}</p>
      </div>
    </div>
  )
}

async function loadWorkspaces(): Promise<Workspace[]> {
  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (userError || !userData.user) throw new Error(userError?.message ?? "Not signed in")
  const { data, error } = await supabase.from("workspace_members").select("role, workspaces(id, name, slug, archived_at)").eq("user_id", userData.user.id)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as {
    role: Workspace["role"]
    workspaces: { id: string; name: string; slug: string; archived_at?: string | null } | { id: string; name: string; slug: string; archived_at?: string | null }[] | null
  }[]
  return rows
    .flatMap((row) => {
      const workspace = Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces
      if (!workspace || workspace.archived_at) return []
      return [{ id: workspace.id, name: workspace.name, slug: workspace.slug, role: row.role }]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

function DemoWorkspace({ children, role = "owner" }: { children: ReactNode; role?: Workspace["role"] }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>(demoWorkspaces.map((item) => ({ ...item, role })))
  const [workspaceId, setWorkspaceIdState] = useState(demoWorkspaces[0].id)
  const workspace = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0]

  function setWorkspaceId(id: string) {
    setWorkspaceIdState(id)
  }

  async function createWorkspace(name: string) {
    const id = `ws-${Math.random().toString(36).slice(2, 8)}`
    const next = { id, name: name.trim(), slug: name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"), role: "owner" as const }
    setWorkspaces((current) => [...current, next])
    setWorkspaceId(id)
  }

  async function renameWorkspace(name: string) {
    setWorkspaces((current) => current.map((item) => (item.id === workspaceId ? { ...item, name: name.trim() } : item)))
  }

  return (
    <WorkspaceContext.Provider
      value={{
        workspaceId,
        workspace,
        workspaces,
        setWorkspaceId,
        createWorkspace,
        renameWorkspace,
        demo: true,
        basePath: "/preview",
        userId: demoUserId,
        email: demoEmail,
        displayName: "Jordan",
        avatarUrl: null,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  )
}

export function WorkspaceProvider({ session, demo = false, role = "owner", children }: { session?: Session | null; demo?: boolean; role?: Workspace["role"]; children: ReactNode }) {
  if (demo) return <DemoWorkspace role={role}>{children}</DemoWorkspace>
  return <LiveWorkspace session={session ?? null}>{children}</LiveWorkspace>
}

function LiveWorkspace({ session, children }: { session: Session | null; children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null)
  const [workspaceId, setWorkspaceIdState] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [heal, setHeal] = useState<WorkspaceHealState>("idle")
  const healing = useRef(false)

  useEffect(() => {
    let cancelled = false
    healing.current = false
    setHeal("idle")
    setWorkspaces(null)
    setWorkspaceIdState(null)
    setError(null)
    void loadWorkspaces()
      .then((next) => {
        if (cancelled) return
        if (!next.length) {
          setWorkspaces([])
          setWorkspaceIdState(null)
          return
        }
        const stored = localStorage.getItem(STORAGE_KEY)
        const selected = next.some((workspace) => workspace.id === stored) ? stored : next[0].id
        setWorkspaces(next)
        setWorkspaceIdState(selected)
      })
      .catch((loadError: Error) => {
        if (!cancelled) setError(loadError.message)
      })
    return () => {
      cancelled = true
    }
  }, [session?.user.id])

  useEffect(() => {
    if (!workspaces || workspaces.length > 0 || error || healing.current) return
    healing.current = true
    let cancelled = false
    setHeal("running")
    void (async () => {
      const { serverPost } = await import("./api")
      const result = await serverPost<{ workspaceId: string | null; skipped: "invite" | null }>("/account/workspace", {})
      if (cancelled) return
      if (result.skipped === "invite" || !result.workspaceId) {
        setHeal("invite")
        return
      }
      const next = await loadWorkspaces()
      if (cancelled) return
      if (!next.length) {
        setHeal("failed")
        return
      }
      const stored = localStorage.getItem(STORAGE_KEY)
      const selected = next.some((workspace) => workspace.id === stored) ? stored : next[0].id
      setWorkspaces(next)
      setWorkspaceIdState(selected)
    })().catch((healError: Error) => {
      if (!cancelled) {
        setError(healError.message)
        setHeal("failed")
      }
    })
    return () => {
      cancelled = true
    }
  }, [workspaces, error])

  function setWorkspaceId(id: string) {
    setWorkspaceIdState(id)
    localStorage.setItem(STORAGE_KEY, id)
  }

  async function createWorkspace(name: string) {
    const { data, error: createError } = await supabase.rpc("create_workspace", { p_name: name })
    if (createError) throw new Error(createError.message)
    const next = await loadWorkspaces()
    setWorkspaces(next)
    const created = typeof data === "string" ? data : next[next.length - 1]?.id
    if (created) setWorkspaceId(created)
  }

  async function renameWorkspace(name: string) {
    if (!workspaceId) return
    const trimmed = name.trim()
    const { serverPost } = await import("./api")
    const saved = await serverPost<{ name: string }>(`/workspaces/${workspaceId}/rename`, { name: trimmed })
    setWorkspaces((current) => current?.map((item) => (item.id === workspaceId ? { ...item, name: saved.name } : item)) ?? current)
  }

  const phase = workspaceSetupPhase({
    loadError: error,
    loaded: workspaces !== null,
    workspaceCount: workspaces?.length ?? 0,
    heal,
  })
  if (phase.phase === "blocked") return <InviteOnlyScreen title={phase.title} message={phase.body} />
  if (phase.phase !== "ready" || !workspaces || !workspaceId) {
    return (
      <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
        <p className="text-sm text-muted-foreground">{phase.body || "Loading workspace…"}</p>
      </div>
    )
  }
  const workspace = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0]

  return (
    <WorkspaceContext.Provider
      value={{
        workspaceId,
        workspace,
        workspaces,
        setWorkspaceId,
        createWorkspace,
        renameWorkspace,
        demo: false,
        basePath: "",
        userId: session?.user.id ?? null,
        email: session?.user.email ?? null,
        displayName: userLabel(session),
        avatarUrl: userAvatar(session),
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  )
}

function userLabel(session: Session | null): string | null {
  const meta = (session?.user.user_metadata ?? {}) as { full_name?: string; name?: string }
  return meta.full_name || meta.name || null
}

function userAvatar(session: Session | null): string | null {
  const meta = (session?.user.user_metadata ?? {}) as { avatar_url?: string; picture?: string }
  return meta.avatar_url || meta.picture || null
}

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error("WorkspaceProvider is missing")
  return value
}

export function useCanAdmin() {
  const { workspace } = useWorkspace()
  return workspace.role === "owner" || workspace.role === "admin"
}

export function usePaths() {
  const { basePath } = useWorkspace()
  return {
    home: `${basePath}/home`,
    inbox: `${basePath}/inbox`,
    conversations: `${basePath}/conversations`,
    conversation: (id: string) => `${basePath}/conversations/${id}`,
    tasks: `${basePath}/tasks`,
    board: `${basePath}/board`,
    newTask: `${basePath}/tasks/new`,
    task: (id: string) => `${basePath}/tasks/${id}`,
    taskOutput: (id: string) => `${basePath}/tasks/${id}/output`,
    loops: `${basePath}/loops`,
    newLoop: `${basePath}/loops/new`,
    loop: (id: string) => `${basePath}/loops/${id}`,
    loopFile: (loopId: string, fileId: string) => `${basePath}/loops/${loopId}/files/${fileId}`,
    file: (fileId: string) => `${basePath}/files/${fileId}`,
    workflows: `${basePath}/loops`,
    newWorkflow: `${basePath}/loops/new`,
    workflow: (id: string) => `${basePath}/loops/${id}`,
    knowledge: `${basePath}/knowledge`,
    documents: `${basePath}/knowledge/documents`,
    knowledgeDoc: (id: string) => `${basePath}/knowledge/documents/${id}`,
    facts: `${basePath}/knowledge/general`,
    general: `${basePath}/knowledge/general`,
    agents: `${basePath}/agents`,
    approvals: `${basePath}/approvals`,
    analytics: `${basePath}/analytics`,
    agentAnalytics: (id: string) => `${basePath}/analytics/${id}`,
    checkIns: (id: string) => `${basePath}/agents/${id}/check-ins`,
    connectAgent: (kind: string) => `${basePath}/agents/connect/${kind}`,
    settings: `${basePath}/settings`,
  }
}
