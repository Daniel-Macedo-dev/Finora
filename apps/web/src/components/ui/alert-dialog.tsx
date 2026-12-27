/* The kit's alert dialog, as looks only (see ./dialog): the text of a question
   and the row of its answers. */
import * as React from "react"
import { cn } from "cn"

import { footerClass } from "./dialog"

function AlertDialogDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="alert-dialog-description"
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(footerClass, className)}
      {...props}
    />
  )
}

export { AlertDialogDescription, AlertDialogFooter }
