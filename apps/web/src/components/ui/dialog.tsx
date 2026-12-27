/* The kit's dialog, as looks only: the behaviour is the native <dialog> of
   components/Dialog, so no Base UI root is mounted. */
import * as React from "react"
import { cn } from "cn"

/* On the element itself: the reset takes the native centring and padding, and
   `open:` keeps a dialog not yet shown from being laid out. */
const dialogContentClass =
  "m-auto w-full max-w-[calc(100%-2rem)] gap-4 rounded-xl border-0 bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 [animation-fill-mode:backwards] before:hidden open:flex open:flex-col sm:max-w-sm"

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="dialog-title"
      className={cn("text-base leading-none font-medium", className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t border-border bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  )
}

export { DialogFooter, DialogHeader, DialogTitle, dialogContentClass }
