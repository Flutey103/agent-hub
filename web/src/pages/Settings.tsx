import { useEffect, useState, type FormEvent } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { cleanDisplayName, displayNameError, nameFromEmail } from "../../../shared/display-name"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { PageHeader } from "@/components/ui-bits"
import { checkEmailReset, signInErrorMessage } from "@/lib/auth-copy"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { serverSend } from "@/lib/api"
import { useMembers } from "@/lib/queries"
import { supabase, supabaseConfigured } from "@/lib/supabase"
import { useTheme, type ThemeChoice } from "@/lib/theme"
import { usePageTitle } from "@/lib/utils"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

export default function SettingsPage() {
  usePageTitle(`Settings — ${productName}`)
  const { workspace, email, renameWorkspace, demo } = useWorkspace()
  const { theme, setTheme } = useTheme()
  const locked = usePreviewLock()
  const [name, setName] = useState(workspace.name)
  useEffect(() => {
    setName(workspace.name)
  }, [workspace.id, workspace.name])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [resetNote, setResetNote] = useState<string | null>(null)

  async function save(event: FormEvent) {
    event.preventDefault()
    if (demo) {
      await renameWorkspace(name)
      toast("Workspace renamed in the preview")
      return
    }
    setBusy(true)
    setError(null)
    try {
      await renameWorkspace(name)
      toast("Workspace renamed")
    } catch (renameError) {
      setError((renameError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function sendReset() {
    if (!email || !supabaseConfigured) return
    if (locked("Sending a reset link")) return
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` })
    if (resetError) setResetNote(signInErrorMessage(resetError.message))
    else setResetNote(checkEmailReset(email))
  }

  async function signOut() {
    if (!demo) await supabase.auth.signOut()
    window.location.assign("/")
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="Settings" description="This workspace, the people in it, and your account." />
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-medium">Workspace</h2>
        <p className="text-sm text-muted-foreground">
          {workspace.role === "member" ? "Member" : "Admin"} · {workspace.slug}
        </p>
        {workspace.role === "member" ? <p className="text-sm text-muted-foreground">Only an admin can rename the workspace.</p> : (
        <form className="space-y-3" onSubmit={save}>
          <Field label="Name">
            <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
          </Field>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save name"}
          </Button>
        </form>
        )}
      </section>
      <MembersPanel />
      <YourName />
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-medium">Account</h2>
        <p className="text-sm">{email ?? "Signed in"}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Button variant="outline" onClick={() => void sendReset()} disabled={!email || demo}>
            Email me a reset link
          </Button>
          <Button variant="outline" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
        {resetNote ? <p className="text-sm text-muted-foreground">{resetNote}</p> : null}
      </section>
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-medium">Appearance</h2>
        <div className="grid grid-cols-3 gap-2">
          {(["light", "dark", "system"] as ThemeChoice[]).map((choice) => (
            <Button key={choice} variant={theme === choice ? "secondary" : "outline"} onClick={() => setTheme(choice)}>
              {choice[0].toUpperCase() + choice.slice(1)}
            </Button>
          ))}
        </div>
      </section>
      <MyReports />
      <BillingPanel />
    </div>
  )
}

const STATUS_LABEL: Record<string, string> = {
  new: "New",
  triaged: "Triaged",
  fix_requested: "Fix requested",
  in_progress: "In progress",
  fixed: "Fixed",
  wont_fix: "Won't fix",
  duplicate: "Duplicate",
}

function BillingPanel() {
  const { workspace, workspaceId, demo } = useWorkspace()
  const [params] = useSearchParams()
  const canAdmin = workspace.role === "owner" || workspace.role === "admin"
  const [busy, setBusy] = useState<"checkout" | "portal" | null>(null)
  const billing = useQuery({
    queryKey: ["billing", workspaceId, demo],
    enabled: canAdmin && !demo,
    queryFn: () => serverSend<{ testMode: boolean; plan: string; status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; canManage: boolean }>("GET", `/workspaces/${workspaceId}/billing`),
  })
  if (!canAdmin) return null
  const notice = params.get("billing") === "success" ? "Stripe is confirming the payment. The plan updates when that lands." : params.get("billing") === "cancel" ? "Checkout was cancelled." : null
  const view = demo
    ? { testMode: true, plan: "free", status: "none", currentPeriodEnd: null, cancelAtPeriodEnd: false, canManage: false }
    : billing.data

  async function open(kind: "checkout" | "portal") {
    if (demo) {
      toast("Billing is preview only")
      return
    }
    setBusy(kind)
    try {
      const result = await serverSend<{ url: string }>("POST", `/workspaces/${workspaceId}/billing/${kind}`)
      window.location.assign(result.url)
    } catch (error) {
      toast.error((error as Error).message)
      setBusy(null)
    }
  }

  const status = view?.status === "past_due" ? "Payment failed" : view?.status === "active" ? "Active" : view?.status === "trialing" ? "Trial" : view?.status === "canceled" ? "Canceled" : "No subscription"
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">Billing</h2>
        {view?.testMode ? <span className="rounded-full border px-2 py-0.5 text-xs">Test mode</span> : null}
      </div>
      <p className="text-sm text-muted-foreground">Pro is billed per workspace. Nothing else in the app is locked to Pro.</p>
      {notice ? <p className="text-sm">{notice}</p> : null}
      {!demo && billing.isLoading ? <p className="text-sm text-muted-foreground">Loading billing…</p> : null}
      {!demo && billing.error ? <p className="text-sm text-destructive">{billing.error.message}</p> : null}
      {view ? (
        <>
          <p className="text-sm">{view.plan === "pro" ? "Pro" : "Free"} · {status}{view.cancelAtPeriodEnd ? " · Cancels at period end" : ""}</p>
          {view.currentPeriodEnd ? <p className="text-xs text-muted-foreground">Current period ends {new Date(view.currentPeriodEnd).toLocaleDateString()}</p> : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <Button className="w-full" disabled={busy !== null} onClick={() => void open("checkout")}>{busy === "checkout" ? "Opening…" : "Upgrade to Pro"}</Button>
            <Button variant="outline" className="w-full" disabled={busy !== null || !view.canManage} onClick={() => void open("portal")}>{busy === "portal" ? "Opening…" : "Manage billing"}</Button>
          </div>
        </>
      ) : null}
    </section>
  )
}

function MyReports() {
  const { workspace, demo } = useWorkspace()
  const reports = useQuery({
    queryKey: ["issues", workspace.id, demo],
    enabled: !demo,
    queryFn: () => serverSend<{ reports: { id: string; title: string; status: string; created_at: string }[] }>("GET", `/issues?workspace=${workspace.id}`),
  })
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">My reports</h2>
      {demo ? <p className="text-sm text-muted-foreground">Reports are not saved in the sample workspace.</p> : null}
      {!demo && reports.isLoading ? <p className="text-sm text-muted-foreground">Loading reports…</p> : null}
      {!demo && reports.error ? <p className="text-sm text-destructive">{reports.error.message}</p> : null}
      {!demo && reports.data?.reports.length === 0 ? <p className="text-sm text-muted-foreground">You have not sent a report yet.</p> : null}
      <ul className="space-y-2">
        {(reports.data?.reports ?? []).map((report) => (
          <li key={report.id} className="flex min-h-11 items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{report.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{STATUS_LABEL[report.status] ?? report.status}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function YourName() {
  const { displayName, email, userId } = useWorkspace()
  const locked = usePreviewLock()
  const [name, setName] = useState(displayName ?? "")
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setName(displayName ?? "")
  }, [displayName])

  async function save(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    const problem = displayNameError(name)
    if (problem) {
      setError(problem)
      return
    }
    if (locked("Saving your name")) return
    if (!userId || !supabaseConfigured) {
      setMessage("Name saved in the preview")
      return
    }
    setBusy(true)
    setError(null)
    const cleaned = cleanDisplayName(name)
    const { error: profileError } = await supabase.from("profiles").upsert({ user_id: userId, display_name: cleaned, updated_at: new Date().toISOString() })
    if (profileError) {
      setError(profileError.message)
      setBusy(false)
      return
    }
    const { error: authError } = await supabase.auth.updateUser({ data: { full_name: cleaned } })
    setBusy(false)
    if (authError) {
      setError(authError.message)
      return
    }
    setMessage("Name saved")
    toast("Name saved")
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">Your name</h2>
      <p className="text-sm text-muted-foreground">This is how you appear to other people.{!displayName && email ? ` Until you set one, they see ${nameFromEmail(email) ?? "your email"}.` : null}</p>
      <form className="space-y-3" onSubmit={(event) => void save(event)}>
        <Field label="Name">
          <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoComplete="name" />
        </Field>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save name"}</Button>
      </form>
    </section>
  )
}

function roleLabel(role: string) {
  return role === "owner" || role === "admin" ? "Admin" : "Member"
}

function MembersPanel() {
  const { workspaceId, workspace, userId, demo } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const fallback = useMembers()
  const people = useQuery({
    queryKey: ["people", workspaceId, demo],
    queryFn: async () => {
      if (demo) {
        return {
          people: [
            { user_id: userId ?? "user-jordan", email: "jordan@example.com", name: "Jordan", role: "owner" },
            { user_id: "user-sam", email: "sam@example.com", name: "Sam", role: "member" },
          ],
        }
      }
      return serverSend<{ people: { user_id: string; email: string | null; name: string | null; role: string }[] }>("GET", `/workspaces/${workspaceId}/people`)
    },
  })
  const canAdmin = workspace.role === "owner" || workspace.role === "admin"
  const invites = useQuery({
    queryKey: ["invites", workspaceId, demo],
    enabled: canAdmin,
    queryFn: async () => {
      if (demo) return { invites: [{ id: "invite-ada", email: "ada@example.com", role: "member", status: "pending", expires_at: new Date(Date.now() + 6 * 86400000).toISOString() }] }
      return serverSend<{ invites: { id: string; email: string; role: string; status: string; expires_at: string }[] }>("GET", `/workspaces/${workspaceId}/invites`)
    },
  })
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("member")
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rows = people.data?.people ?? (fallback.data ?? []).map((member) => ({ ...member, email: null as string | null, name: null as string | null }))

  async function invite(event: FormEvent) {
    event.preventDefault()
    if (locked("Creating an invite")) return
    setError(null)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/invites`, { email, role: workspace.role === "owner" ? role : "member" })
      setSent(true)
      setEmail("")
      await qc.invalidateQueries({ queryKey: ["invites"] })
    } catch (inviteError) {
      setError((inviteError as Error).message)
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">Members</h2>
      <p className="text-sm text-muted-foreground">Owners and admins can invite by email. The message lasts 7 days and can be used once. An admin can invite a member. Only an owner can invite an admin.</p>
      <ul className="space-y-2">
        {rows.map((member) => (
          <li key={member.user_id} className="flex min-h-11 flex-col gap-2 rounded-md border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0">
              <span className="block truncate font-medium">{member.name || nameFromEmail(member.email) || "Member"}{member.user_id === userId ? " (you)" : ""}</span>
              {member.email ? <span className="block truncate text-xs text-muted-foreground">{member.email}</span> : null}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{roleLabel(member.role)}</span>
              {canAdmin && member.role === "member" ? (
                <>
                  <Button variant="outline" className="h-9" onClick={() => locked("Promoting") || void serverSend("POST", `/workspaces/${workspaceId}/people/${member.user_id}/promote`).then(() => qc.invalidateQueries({ queryKey: ["people"] }))}>Make admin</Button>
                  <Button variant="outline" className="h-9" onClick={() => locked("Removing") || void serverSend("DELETE", `/workspaces/${workspaceId}/people/${member.user_id}`).then(() => qc.invalidateQueries({ queryKey: ["people"] }))}>Remove</Button>
                </>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {canAdmin ? (
        <form className="grid gap-2" onSubmit={(event) => void invite(event)}>
          <Field label="Invite by email">
            <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required placeholder="ada@example.com" />
          </Field>
          <Field label="Role">
            <Select value={workspace.role === "owner" ? role : "member"} onValueChange={setRole} options={workspace.role === "owner" ? [{ value: "member", label: "Member" }, { value: "admin", label: "Admin" }] : [{ value: "member", label: "Member" }]} />
          </Field>
          <Button className="w-full sm:w-auto" type="submit">Send invite</Button>
        </form>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {sent ? <p className="text-sm text-muted-foreground">If this email can join, a message is on its way.</p> : null}
      {canAdmin && (invites.data?.invites ?? []).filter((invite) => invite.status === "pending").length ? (
        <ul className="space-y-2">
          {(invites.data?.invites ?? []).filter((invite) => invite.status === "pending").map((invite) => (
            <li key={invite.id} className="flex flex-col gap-2 rounded-md border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0">
                <span className="block truncate">{invite.email}</span>
                <span className="text-xs text-muted-foreground">{invite.role} · expires {new Date(invite.expires_at).toLocaleDateString()}</span>
              </span>
              <span className="flex gap-2">
                <Button variant="outline" className="h-9" onClick={() => locked("Resending") || void serverSend("POST", `/workspaces/${workspaceId}/invites/${invite.id}/reissue`).then(() => qc.invalidateQueries({ queryKey: ["invites"] }))}>Resend</Button>
                <Button variant="outline" className="h-9" onClick={() => locked("Revoking") || void serverSend("POST", `/workspaces/${workspaceId}/invites/${invite.id}/revoke`).then(() => qc.invalidateQueries({ queryKey: ["invites"] }))}>Revoke</Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
