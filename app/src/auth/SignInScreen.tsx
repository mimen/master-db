import { useAuthActions } from "@convex-dev/auth/react"
import { useState } from "react"

import { Button } from "@/components/ui/button"

function currentRedirectUrl(): string {
  const { origin, pathname, search } = window.location
  return pathname === "/" && !search ? origin : `${origin}${pathname}${search}`
}

export function SignInScreen() {
  const { signIn } = useAuthActions()
  const [signingIn, setSigningIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSignIn() {
    if (signingIn) return
    setSigningIn(true)
    setError(null)
    try {
      // Preserve the current path and query string so deep links like /saved
      // return there after Google auth. Server-side allowlist in convex/auth.ts
      // validates the origin prefix.
      await signIn("google", { redirectTo: currentRedirectUrl() })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start Google sign-in.")
      setSigningIn(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex w-full max-w-sm flex-col gap-6 rounded-lg border bg-card p-8 shadow-sm">
        <div className="flex flex-col gap-2 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">
            master-db
          </h1>
          <p className="text-sm text-muted-foreground">
            Personal data hub. Sign in with the owner account to continue.
          </p>
        </div>
        <Button
          className="w-full"
          disabled={signingIn}
          onClick={() => void handleSignIn()}
        >
          {signingIn ? "Signing in..." : "Sign in with Google"}
        </Button>
        {error && (
          <p role="alert" className="text-center text-xs text-destructive">
            {error}
          </p>
        )}
        <p className="text-center text-xs text-muted-foreground">
          Restricted to a single account. Other Google identities will be
          rejected.
        </p>
      </div>
    </div>
  )
}
