export function Avatar({ name }: { name: string }) {
  return (
    <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-foreground/10 bg-linear-to-b from-foreground/10 to-foreground/5 text-sm font-medium text-foreground/80">
      {name.charAt(0).toUpperCase()}
    </div>
  )
}
