import { useState, type FormEvent } from "react"
import { Link } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { serverPost } from "@/lib/api"
import { supabase, supabaseConfigured } from "@/lib/supabase"
import { usePageTitle } from "@/lib/utils"

type SampleState = "ready" | "expired" | "revoked" | "wrong"

export function InviteAcceptPage({ sample = false, retired = false }: { sample?: boolean; retired?: boolean }) {
  usePageTitle(`Invite — ${productName}`)
  const params = new URLSearchParams(window.location.search)
  const inviteId = params.get("invite")
  const sampleState = (params.get("state") as SampleState | null) ?? "ready"
  if (retired) return <InviteMessage title="This link has expired" body="Ask an admin to send a new invite. Old copy links no longer work." />
  if (sample) return <InviteMessage title="Join Northwind Studio" body={sampleCopy(sampleState)} />
  return <LiveAccept inviteId={inviteId} />
}

function sampleCopy(state: SampleState): string {
  if (state === "expired") return "This invite has expired. Ask an admin to resend it."
  if (state === "revoked") return "This invite was revoked. Ask an admin to send a new one."
  if (state === "wrong") return "This invite is for a different account. Sign out and open the email again."
  return "You are signed in as the invited email. Set a password to finish joining."
}

function InviteMessage({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="w-full max-w-md space-y-3 rounded-lg border p-6">
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{body}</p>
        <Link className="inline-flex min-h-11 items-center text-sm underline" to="/login">Sign in</Link>
      </div>
    </div>
  )
}

function LiveAccept({ inviteId }: { inviteId: string | null }) {
  const [error, setError] = useState<string | null>(inviteId ? null : "This invite link is missing an id.")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const needsPassword = sessionStorage.getItem("ah_invite_password") === "1"

  async function signOut() {
    if (supabaseConfigured) await supabase.auth.signOut()
    window.location.assign("/login")
  }

  async function join(event: FormEvent) {
    event.preventDefault()
    if (!inviteId || !supabaseConfigured) return
    setBusy(true)
    setError(null)
    try {
      if (needsPassword) {
        if (password.length < 8) throw new Error("Password must be at least 8 characters")
        const updated = await supabase.auth.updateUser({ password })
        if (updated.error) throw new Error(updated.error.message)
        sessionStorage.removeItem("ah_invite_password")
      }
      await serverPost(`/invites/${inviteId}/accept`)
      setDone(true)
    } catch (joinError) {
      setError(joinError instanceof Error ? joinError.message : "Could not join")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="w-full max-w-md space-y-4 rounded-lg border p-6">
        <h1 className="text-lg font-semibold">Join {productName}</h1>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {done ? (
          <p className="text-sm">You have joined. Continue to the workspace.</p>
        ) : (
          <form className="space-y-3" onSubmit={(event) => void join(event)}>
            {needsPassword ? (
              <Field label="Password" hint="At least 8 characters. This is the first time this email has signed in.">
                <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" />
              </Field>
            ) : (
              <p className="text-sm text-muted-foreground">We'll add this signed-in email to the workspace if it matches the invite.</p>
            )}
            <Button className="w-full" disabled={busy || !inviteId}>{busy ? "Joining…" : "Join workspace"}</Button>
          </form>
        )}
        {done ? <Link className="inline-flex min-h-11 items-center text-sm underline" to="/home">Open the workspace</Link> : null}
        <Button variant="outline" className="w-full" type="button" onClick={() => void signOut()}>Sign out and try another account</Button>
      </div>
    </div>
  )
}
