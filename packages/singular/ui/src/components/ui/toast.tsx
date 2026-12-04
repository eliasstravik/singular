// Short messages after an action: UI SDK's toast. toast("Saved"), toast.success(…), toast.error(…) work from anywhere.
import * as React from "react"
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { useFormat } from "@/lib/format"
import { Toast, ToastClose, ToastDescription, ToastRegion, ToastTitle, toast } from "@ui-sdk/react/toast"

export { toast }

export function Toaster() {
  const f = useFormat()
  return (
    <ToastRegion className="fixed right-4 bottom-4 z-[100] flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 outline-none max-sm:right-1/2 max-sm:translate-x-1/2">
      {() => (
        <Toast className="pop group/toast relative flex items-start gap-3 rounded-lg border bg-popover p-4 pr-10 text-popover-foreground shadow-lg">
          <span className="mt-0.5 hidden shrink-0 group-data-[type=success]/toast:block group-data-[type=success]/toast:text-success">
            <CircleCheckIcon className="size-4" />
          </span>
          <span className="mt-0.5 hidden shrink-0 group-data-[type=error]/toast:block group-data-[type=error]/toast:text-destructive">
            <OctagonXIcon className="size-4" />
          </span>
          <span className="mt-0.5 hidden shrink-0 group-data-[type=warning]/toast:block group-data-[type=warning]/toast:text-warning">
            <TriangleAlertIcon className="size-4" />
          </span>
          <span className="mt-0.5 hidden shrink-0 group-data-[type=info]/toast:block">
            <InfoIcon className="size-4" />
          </span>
          <div className="grid gap-0.5">
            <ToastTitle className="text-sm font-medium" />
            <ToastDescription className="text-sm text-muted-foreground empty:hidden" />
          </div>
          <ToastClose aria-label={f.t("kit.close")} className="absolute top-3 right-3 rounded-xs opacity-70 outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4">
            <XIcon />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  )
}
