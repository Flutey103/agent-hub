import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { safeNext } from "../../../shared/invite-redirect"
import { supabase, supabaseConfigured } from "@/lib/supabase"
import { usePageTitle } from "@/lib/utils"

export default function AuthConfirmPage() {
  usePageTitle(`Confirm — ${productName}`)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const tokenHash = params.get("token_hash")
    const type = params.get("type")
    const next = safeNext(params.get("next"), window.location.origin)
    if (!supabaseConfigured) {
      setError("Sign-in is not configured in this build.")
      return
    }
    if (!tokenHash || (type !== "invite" && type !== "magiclink" && type !== "email")) {
      setError("This link is not valid.")
      return
    }
    void supabase.auth.verifyOtp({ token_hash: tokenHash, type }).then(({ error: verifyError }) => {
      if (verifyError) {
        setError("This link has expired or was already used.")
        return
      }
      if (type === "invite") sessionStorage.setItem("ah_invite_password", "1")
      else sessionStorage.removeItem("ah_invite_password")
      window.location.assign(next)
    })
  }, [])

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <div className="w-full max-w-md space-y-3 rounded-lg border p-6">
        <h1 className="text-lg font-semibold">Confirming your email</h1>
        {error ? <p className="text-sm text-destructive">{error}</p> : <p className="text-sm text-muted-foreground">One moment.</p>}
        {error ? <Link className="inline-flex min-h-11 items-center text-sm underline" to="/login">Back to sign in</Link> : null}
      </div>
    </div>
  )
}
