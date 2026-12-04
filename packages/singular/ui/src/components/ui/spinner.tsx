import * as React from "react"
import { Loader2Icon } from "lucide-react"
import { cn } from "cn"
import { useFormat } from "@/lib/format"

export function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return <Loader2Icon role="status" aria-label={useFormat().t("chat.loading")} className={cn("size-4 animate-spin", className)} {...props} />
}
