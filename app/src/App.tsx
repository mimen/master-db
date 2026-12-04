import { ConvexAuthProvider } from "@convex-dev/auth/react"
import { ConvexReactClient } from "convex/react"
import { ThemeProvider } from "next-themes"
import { Route, Router, Switch } from "wouter"

import { AuthGate } from "@/auth/AuthGate"
import { DialogManager } from "@/components/dialogs/DialogManager"
import { Layout } from "@/components/layout/Layout"
import { SavedInboxView } from "@/components/SavedInboxView"
import { SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { CountProvider } from "@/contexts/CountContext"
import { DialogProvider } from "@/contexts/DialogContext"
import { HeaderSlotProvider } from "@/contexts/HeaderSlotContext"
import { OptimisticUpdatesProvider } from "@/contexts/OptimisticUpdatesContext"

const convex = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL as string)

export function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <ConvexAuthProvider client={convex}>
        <AuthGate>
          <Router>
            <CountProvider>
              <OptimisticUpdatesProvider>
                <DialogProvider>
                  <SidebarProvider defaultOpen>
                    <Switch>
                      <Route path="/saved" component={SavedInboxView} />
                      <Route>
                        <HeaderSlotProvider>
                          <Layout />
                        </HeaderSlotProvider>
                      </Route>
                    </Switch>
                    <DialogManager />
                    <Toaster />
                  </SidebarProvider>
                </DialogProvider>
              </OptimisticUpdatesProvider>
            </CountProvider>
          </Router>
        </AuthGate>
      </ConvexAuthProvider>
    </ThemeProvider>
  )
}
