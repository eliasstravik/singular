import * as React from "react"
import { Toaster } from "@/components/ui/toast"
import { Spinner } from "@/components/ui/spinner"
import { boot } from "@/lib/api"
import { Router } from "@/lib/router"
import { AuthPage } from "@/auth/page"
import { Chat } from "@/chat/chat"
import { FrameData } from "@/frame/data"
import { Shell } from "@/frame/frame"
import { PublicPage } from "@/public/page"
import { signInEmbedded } from "@/lib/embedded"

/** The site inside a chat's page, signing in with the one-time sign-in the page around it hands over. */
function EmbedSignIn() {
  const [text, setText] = React.useState<string | null>(null)
  React.useEffect(() => signInEmbedded(setText), [])
  return <div className="flex min-h-dvh items-center justify-center p-6 text-center text-sm text-muted-foreground">{text ?? <Spinner />}</div>
}

export function App() {
  return (
    <>
      {boot.surface === "page" && boot.page ? (
        <AuthPage page={boot.page} />
      ) : boot.surface === "chat" ? (
        <Chat />
      ) : boot.surface === "embed" ? (
        <EmbedSignIn />
      ) : boot.surface === "public" ? (
        <PublicPage />
      ) : (
        <FrameData
          signedIn={!!boot.signedIn}
          loading={
            <div className="flex min-h-dvh items-center justify-center text-muted-foreground">
              <Spinner />
            </div>
          }
        >
          <Router>
            <Shell />
          </Router>
        </FrameData>
      )}
      <Toaster />
    </>
  )
}
