import { useEffect, useState, type FormEvent } from "react"
import { Link } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { SERVER_URL } from "@/lib/supabase"
import { usePageTitle } from "@/lib/utils"

export function InviteAcceptPage({ sample = false }: { sample?: boolean }) {
  usePageTitle(`Invite — ${productName}`)
  const token = sample ? "sample" : window.location.pathname.split("/").pop() ?? ""
  const preview = sample
    ? { workspace_name: "Northwind Studio", email: "ada@example.com", account_exists: false }
    : null
  return <InviteForm token={token} initial={preview} />
}

function InviteForm({ token, initial }: { token: string; initial: { workspace_name: string; email: string; account_exists: boolean } | null }) {
  const [info, setInfo] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [password, setPassword] = useState("")
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (info || !token) return
    let cancelled = false
    void fetch(`${SERVER_URL}/api/invite/${token}`)
      .then(async (response) => {
        const body = await response.json().catch(() => ({}))
        if (cancelled) return
        if (!response.ok) setError((body as { error?: string }).error ?? "This invite is no longer valid")
        else setInfo(body as { workspace_name: string; email: string; account_exists: boolean })
      })
      .catch((loadError: Error) => {
        if (!cancelled) setError(loadError.message)
      })
    return () => {
      cancelled = true
    }
  }, [info, token])

  async function createAccount(event: FormEvent) {
    event.preventDefault()
    if (initial) return
    setBusy(true)
    setError(null)
    const response = await fetch(`${SERVER_URL}/api/invite/${token}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    })
    const body = await response.json().catch(() => ({}))
    setBusy(false)
    if (!response.ok) {
      setError((body as { error?: string }).error ?? "Could not create the account")
      return
    }
    setDone(true)
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="w-full max-w-md space-y-4 rounded-lg border p-6">
        <h1 className="text-lg font-semibold">Join {info?.workspace_name ?? productName}</h1>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {info ? (
          <>
            <p className="text-sm text-muted-foreground">This invite is for {info.email}. It cannot be used for a different account.</p>
            {done ? (
              <p className="text-sm">Account created. Sign in with that email to open the workspace.</p>
            ) : info.account_exists ? (
              <p className="text-sm">Sign in as {info.email}, then open this link again to join.</p>
            ) : (
              <form className="space-y-3" onSubmit={(event) => void createAccount(event)}>
                <Field label="Password" hint="At least 8 characters. This creates the account for the invited email.">
                  <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" />
                </Field>
                <Button className="w-full" disabled={busy || Boolean(initial)}>{busy ? "Creating…" : "Create account"}</Button>
              </form>
            )}
          </>
        ) : null}
        <Link className="inline-flex min-h-11 items-center text-sm underline" to="/login">Sign in</Link>
      </div>
    </div>
  )
}
