import * as React from 'react'

import { cn } from '@/lib/utils'

// Input's multi-line sibling: the same hairline box, focus shown the same way.
function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'min-h-24 w-full min-w-0 resize-y rounded-xl border border-foreground/10 bg-glass-control px-3 py-2 text-sm outline-none transition-colors placeholder:text-foreground/50 hover:border-foreground/25 focus:border-foreground/40 focus:bg-card disabled:opacity-40',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
