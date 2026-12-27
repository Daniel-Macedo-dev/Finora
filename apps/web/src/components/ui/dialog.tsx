/* The kit's dialog, as looks only: the behaviour is the native <dialog> of
   components/Dialog, so no Base UI root is mounted. */
import * as React from "react"
import { cn } from "cn"

/* On the element itself: the reset takes the native padding, and `open:` keeps a
   dialog not yet shown from being laid out. The bottom room is the body's, so a
   footer held by a page sheet sticks to the edge. Where it sits and how wide it
   is stay in Dialog.css, which a page sheet can override. */
const dialogContentClass =
  "gap-4 rounded-xl border-0 bg-popover p-4 pb-0 text-sm text-popover-foreground ring-1 ring-foreground/10 [animation-fill-mode:backwards] open:flex open:flex-col"

/* The footer's band, opaque so that fields do not show through a held one. Which
   way its buttons run is left to Dialog.css, for a page sheet to change. */
const footerClass =
  "-mx-4 -mb-4 flex justify-end gap-2 rounded-b-xl border-t border-border bg-popover bg-linear-to-t from-muted/50 to-muted/50 p-4"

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
      className={cn(footerClass, className)}
      {...props}
    />
  )
}

export { DialogFooter, DialogHeader, DialogTitle, dialogContentClass, footerClass }
