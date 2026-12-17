import * as React from 'react'

import { cn } from '@/lib/utils'

// Focus is shown through the border and fill.
function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'h-9 w-full min-w-0 rounded-xl border border-foreground/10 bg-glass-control px-3 text-sm outline-none transition-colors placeholder:text-foreground/50 hover:border-foreground/25 focus:border-foreground/40 focus:bg-card read-only:text-foreground/60 disabled:opacity-40',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
