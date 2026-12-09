import { useEffect, useState, type FormEvent, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { serverPost } from "@/lib/api"
import { useAuth } from "@/lib/auth"
import { SERVER_URL, supabase, supabaseConfigured } from "@/lib/supabase"
import { usePageTitle } from "@/lib/utils"
import { WORKSPACE_STORAGE_KEY } from "@/lib/workspace"

type SampleState = "ready" | "expired" | "revoked" | "wrong" | "used"
type Preview =
  | { state: "missing" | "revoked" | "expired" | "accepted" }
  | { state: "pending"; workspace_id: string; workspace_name: string }

const CLOSED: Record<"missing" | "revoked" | "expired" | "accepted", { title: string; body: string }> = {
  missing: { title: "This invite link is not valid", body: "Ask an admin to send a new invite." },
  revoked: { title: "This invite has been revoked", body: "Ask an admin to send a new invite." },
  expired: { title: "This invite has expired", body: "Ask an admin to resend it." },
  accepted: { title: "This invite has already been used", body: "If you already joined, sign in and open the workspace." },
}

export function InviteAcceptPage({ sample = false, retired = false }: { sample?: boolean; retired?: boolean }) {
  usePageTitle(`Invite — ${productName}`)
  const params = new URLSearchParams(window.location.search)
  const inviteId = params.get("invite")
  const sampleState = (params.get("state") as SampleState | null) ?? "ready"
  if (retired) return <ClosedInvite title="This link has expired" body="Ask an admin to send a new invite. Old copy links no longer work." />
  if (sample) return <SampleAccept state={sampleState} />
  if (!supabaseConfigured) return <ClosedInvite title="Sign-in is not configured" body="This build has no sign-in service configured." />
  return <LiveAccept inviteId={inviteId} />
}

function SampleAccept({ state }: { state: SampleState }) {
  if (state === "revoked") return <ClosedInvite {...CLOSED.revoked} />
  if (state === "expired") return <ClosedInvite {...CLOSED.expired} />
  if (state === "used") return <ClosedInvite {...CLOSED.accepted} />
  if (state === "wrong") {
    return (
      <InviteFrame title="Join Northwind Studio">
        <p className="text-sm text-destructive" role="alert">This invite is for a different account. Sign out and open the email again.</p>
        <Link className="inline-flex min-h-11 items-center text-sm underline" to="/login">Sign out and try another account</Link>
      </InviteFrame>
    )
  }
  return (
    <InviteFrame title="Join Northwind Studio">
      <p className="text-sm text-muted-foreground">Accept to take a seat in this workspace.</p>
      <Button className="w-full" type="button">Accept</Button>
    </InviteFrame>
  )
}

function ClosedInvite({ title, body }: { title: string; body: string }) {
  return (
    <InviteFrame title={title}>
      <p className="text-sm text-muted-foreground">{body}</p>
      <Link className="inline-flex min-h-11 items-center text-sm underline" to="/login">Sign in</Link>
    </InviteFrame>
  )
}

function InviteFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="w-full max-w-md space-y-4 rounded-lg border p-6">
        <h1 className="text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  )
}

function returnPath(inviteId: string) {
  return `/invite/accept?invite=${inviteId}`
}

function LiveAccept({ inviteId }: { inviteId: string | null }) {
  const { ready, session } = useAuth()
  const [preview, setPreview] = useState<Preview | null>(inviteId ? null : { state: "missing" })
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const needsPassword = sessionStorage.getItem("ah_invite_password") === "1"
  const next = inviteId ? returnPath(inviteId) : "/home"
  const loginHref = `/login?next=${encodeURIComponent(next)}`
  const signupHref = `/signup?next=${encodeURIComponent(next)}`

  useEffect(() => {
    if (!inviteId) return
    let cancelled = false
    void fetch(`${SERVER_URL}/api/invites/${inviteId}`)
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as { error?: string } | Preview | null
        if (!res.ok) throw new Error(json && "error" in json && json.error ? json.error : "Could not check this invite")
        if (!cancelled) setPreview(json as Preview)
      })
      .catch((loadFailure: Error) => {
        if (!cancelled) setLoadError(loadFailure.message || "Could not check this invite")
      })
    return () => {
      cancelled = true
    }
  }, [inviteId])

  async function signOut() {
    if (supabaseConfigured) await supabase.auth.signOut()
    window.location.assign(loginHref)
  }

  function openWorkspace(workspaceId: string) {
    localStorage.setItem(WORKSPACE_STORAGE_KEY, workspaceId)
    window.location.assign("/home")
  }

  async function join(event: FormEvent) {
    event.preventDefault()
    if (!inviteId) return
    if (!session) {
      window.location.assign(loginHref)
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (needsPassword) {
        if (password.length < 8) throw new Error("Password must be at least 8 characters")
        const updated = await supabase.auth.updateUser({ password })
        if (updated.error) throw new Error(updated.error.message)
        sessionStorage.removeItem("ah_invite_password")
      }
      const joined = await serverPost<{ workspace_id?: string }>(`/invites/${inviteId}/accept`)
      const workspaceId = joined.workspace_id ?? (preview?.state === "pending" ? preview.workspace_id : null)
      if (!workspaceId) throw new Error("Could not open the workspace")
      openWorkspace(workspaceId)
    } catch (joinError) {
      setError(joinError instanceof Error ? joinError.message : "Could not join")
    } finally {
      setBusy(false)
    }
  }

  if (!inviteId) return <ClosedInvite title={CLOSED.missing.title} body={CLOSED.missing.body} />

  if (loadError) {
    return (
      <InviteFrame title={`Join ${productName}`}>
        <p className="text-sm text-destructive" role="alert">{loadError}</p>
      </InviteFrame>
    )
  }

  if (!ready || !preview) {
    return (
      <InviteFrame title={`Join ${productName}`}>
        <p className="text-sm text-muted-foreground">Checking this invite…</p>
      </InviteFrame>
    )
  }

  if (preview.state !== "pending") {
    const closed = CLOSED[preview.state]
    return <ClosedInvite title={closed.title} body={closed.body} />
  }

  const title = `Join ${preview.workspace_name}`
  const workspaceId = preview.workspace_id

  return (
    <InviteFrame title={title}>
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      {error && /already a member/.test(error) ? (
        <Button className="w-full" type="button" onClick={() => openWorkspace(workspaceId)}>Open the workspace</Button>
      ) : !session ? (
        <>
          <p className="text-sm text-muted-foreground">Sign in or create an account with the invited email. You'll come back here to accept.</p>
          <Button asChild className="w-full"><Link to={loginHref}>Sign in to accept</Link></Button>
          <Button asChild variant="outline" className="w-full"><Link to={signupHref}>Create an account</Link></Button>
        </>
      ) : (
        <form className="space-y-3" onSubmit={(event) => void join(event)}>
          {needsPassword ? (
            <Field label="Password" hint="At least 8 characters. This is the first time this email has signed in.">
              <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" />
            </Field>
          ) : (
            <p className="text-sm text-muted-foreground">Accept to take a seat in this workspace.</p>
          )}
          <Button className="w-full" type="submit" disabled={busy}>{busy ? "Accepting…" : "Accept"}</Button>
        </form>
      )}
      {session ? <Button variant="outline" className="w-full" type="button" onClick={() => void signOut()}>Sign out and try another account</Button> : null}
    </InviteFrame>
  )
}
