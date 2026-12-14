import { BarChart3, Bot, ClipboardList, Home, Inbox, Library, LogOut, Menu, Moon, Plus, Repeat, Search, Settings, ShieldCheck, Sun } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { LIVE_REFRESH_MS } from "../../../shared/live-refresh"
import { isReadOnlyLoopNote } from "../../../shared/loop-result"
import { nameFromEmail } from "../../../shared/display-name"
import { ApprovalNavMenu } from "@/components/approval-card"
import { CommandPalette } from "@/components/command-palette"
import { ReportIssue } from "@/components/report-issue"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/dialog"
import { supabase } from "@/lib/supabase"
import { serverSend } from "@/lib/api"
import { useAgentUseApprovals, useOpenApprovals, useTasks } from "@/lib/queries"
import { useQuery } from "@tanstack/react-query"
import { useTheme } from "@/lib/theme"
import { cn } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const NAV = [
  { id: "home", label: "Home", icon: Home },
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "board", label: "Board", icon: ClipboardList },
  { id: "loops", label: "Loops", icon: Repeat },
  { id: "knowledge", label: "Knowledge", icon: Library },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "approvals", label: "Approvals", icon: ShieldCheck },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "settings", label: "Settings", icon: Settings },
] as const

function isActive(pathname: string, base: string, id: string) {
  const path = `${base}/${id}`
  return pathname === path || pathname.startsWith(`${path}/`)
}

export function AppShell({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const paths = usePaths()
  const { demo, email, displayName, basePath, workspace, workspaceId } = useWorkspace()
  const { data: tasks } = useTasks()
  const approvals = useOpenApprovals()
  const useApprovals = useAgentUseApprovals()
  const ownerPending = useApprovals.data?.filter((item) => item.mine && item.status === "pending").length ?? 0
  const { resolved, setTheme } = useTheme()
  const [menu, setMenu] = useState(false)
  const [palette, setPalette] = useState(false)
  const summary = useQuery({
    queryKey: ["inbox-summary", workspaceId, demo],
    enabled: !demo,
    staleTime: 0,
    refetchInterval: LIVE_REFRESH_MS,
    refetchOnWindowFocus: "always",
    queryFn: () => serverSend<{ unread: number }>("GET", `/workspaces/${workspaceId}/inbox/summary`),
  })
  const waitingCount =
    (tasks?.filter((task) => !task.archived_at && !isReadOnlyLoopNote(task) && (task.status === "awaiting_human" || (task.status === "in_review" && task.requires_review) || ((task.abandoned_count ?? 0) >= 3 && !["done", "cancelled", "failed"].includes(task.status)))).length ?? 0) +
    (approvals.data?.length ?? 0)
  const needsYou = demo ? waitingCount : summary.data?.unread ?? 0
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, "")
    document.title = needsYou > 0 ? `(${needsYou}) ${base}` : base
  }, [needsYou, pathname])
  const pathFor = (id: string) => paths[id as keyof typeof paths] as string

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setPalette((open) => !open)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  async function signOut() {
    if (!demo) await supabase.auth.signOut()
    window.location.assign("/")
  }

  function go(id: string) {
    setMenu(false)
    navigate(pathFor(id))
  }

  return (
    <div className="min-h-dvh overflow-x-clip bg-background text-foreground">
      <aside className="fixed inset-y-0 left-0 z-20 hidden h-dvh w-60 flex-col border-r bg-sidebar md:flex">
          <div className="flex h-14 items-center px-3 text-sm font-semibold">{productName}</div>
          <div className="px-3">
            <p className="truncate text-sm font-medium">{workspace.name}</p>
          </div>
          <div className="px-3 pt-3">
            <Button className="w-full" onClick={() => navigate(paths.newTask)}>
              <Plus /> New task
            </Button>
          </div>
          <nav className="mt-3 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2">
            {NAV.map((item) => (
              <NavButton key={item.id} item={item} active={isActive(pathname, basePath, item.id)} count={item.id === "inbox" ? needsYou : item.id === "approvals" ? ownerPending : 0} approvals={item.id === "approvals"} onClick={() => go(item.id)} />
            ))}
          </nav>
          <div className="space-y-1 border-t p-3">
            <Button variant="ghost" className="w-full justify-start" onClick={() => setPalette(true)}>
              <Search /> Search
              <span className="ml-auto text-xs text-muted-foreground">⌘K</span>
            </Button>
            <Button variant="ghost" className="w-full justify-start" onClick={() => setTheme(resolved === "dark" ? "light" : "dark")}>
              {resolved === "dark" ? <Sun /> : <Moon />} {resolved === "dark" ? "Light mode" : "Dark mode"}
            </Button>
            <Button variant="ghost" className="w-full justify-start" onClick={() => void signOut()}>
              <LogOut /> Sign out
            </Button>
            {email ? <p className="truncate px-3 text-xs text-muted-foreground">{email}</p> : null}
          </div>
        </aside>
      <div className="md:pl-60">
        {!demo && !displayName ? (
          <div className="bg-amber-100 px-4 py-2 text-center text-xs text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            Add your name so people know who you are{email ? `. Until then you appear as ${nameFromEmail(email) ?? "your email"}` : ""}.{" "}
            <button type="button" className="underline" onClick={() => navigate(paths.settings)}>Open settings</button>
          </div>
        ) : null}
        {demo ? (
          <div className="bg-amber-100 px-4 py-2 text-center text-xs text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            Sample workspace for {productName}. Nothing you change here is saved.
          </div>
        ) : null}
        <div className="min-w-0">
          <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/95 px-2 backdrop-blur md:hidden">
            <p className="min-w-0 flex-1 truncate text-sm font-medium">{workspace.name}</p>
            <Button size="icon" variant="ghost" className="ml-auto" aria-label="Search" onClick={() => setPalette(true)}>
              <Search />
            </Button>
            <Button size="icon" variant="ghost" aria-label="New task" onClick={() => navigate(paths.newTask)}>
              <Plus />
            </Button>
          </header>
          <main className="mx-auto w-full max-w-6xl px-4 py-4 pb-[calc(5rem+env(safe-area-inset-bottom))] md:px-8 md:py-6 md:pb-8">{children}</main>
        </div>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur md:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div className="grid grid-cols-4">
          {NAV.slice(0, 3).map((item) => (
            <BottomItem key={item.id} item={item} active={isActive(pathname, basePath, item.id)} count={item.id === "inbox" ? needsYou : item.id === "approvals" ? ownerPending : 0} onClick={() => go(item.id)} />
          ))}
          <button type="button" className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] text-muted-foreground" onClick={() => setMenu(true)}>
            <Menu className="size-5" />
            More
          </button>
        </div>
      </nav>
      <Sheet open={menu} onOpenChange={setMenu}>
        <SheetContent side="left" className="w-[min(100%,20rem)]">
          <SheetHeader>
            <SheetTitle>{productName}</SheetTitle>
          </SheetHeader>
          <p className="mb-3 truncate px-1 text-sm font-medium">{workspace.name}</p>
          <nav className="flex flex-col gap-0.5">
            {NAV.map((item) => (
              <NavButton key={item.id} item={item} active={isActive(pathname, basePath, item.id)} count={item.id === "inbox" ? needsYou : item.id === "approvals" ? ownerPending : 0} approvals={item.id === "approvals"} inline onClick={() => go(item.id)} />
            ))}
          </nav>
          <div className="mt-4 space-y-2">
            <Button variant="outline" className="w-full" onClick={() => setTheme(resolved === "dark" ? "light" : "dark")}>
              {resolved === "dark" ? <Sun /> : <Moon />} {resolved === "dark" ? "Light mode" : "Dark mode"}
            </Button>
            <Button variant="outline" className="w-full" onClick={() => void signOut()}>
              <LogOut /> Sign out
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <ReportIssue />
    </div>
  )
}

function NavButton({
  item,
  active,
  count,
  approvals = false,
  inline = false,
  onClick,
}: {
  item: (typeof NAV)[number]
  active: boolean
  count: number
  approvals?: boolean
  inline?: boolean
  onClick: () => void
}) {
  const Icon = item.icon
  return (
    <div className={cn("flex min-h-11 items-center gap-2 rounded-md pr-2", active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
      <button type="button" onClick={onClick} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 text-left text-sm">
        <Icon className="size-4 shrink-0" />
        <span className="flex-1">{item.label}</span>
      </button>
      {approvals ? <ApprovalNavMenu count={count} inline={inline} /> : count > 0 ? <span className="rounded-full bg-amber-500/15 px-1.5 text-xs text-amber-700 dark:text-amber-300">{count}</span> : null}
    </div>
  )
}

function BottomItem({
  item,
  active,
  count,
  onClick,
}: {
  item: (typeof NAV)[number]
  active: boolean
  count: number
  onClick: () => void
}) {
  const Icon = item.icon
  return (
    <button type="button" onClick={onClick} className={cn("relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px]", active ? "text-foreground" : "text-muted-foreground")}>
      <Icon className="size-5" />
      {item.label}
      {count > 0 ? <span className="absolute top-1 right-1 min-w-4 rounded-full bg-amber-500 px-1 text-center text-[10px] font-medium leading-4 text-amber-950" aria-label={`${count} unread`}>{count > 99 ? "99+" : count}</span> : null}
    </button>
  )
}

