import { toast } from 'sonner'
import {
  ACTION_TEXT,
  actionVerb,
  applyAction,
  applyWithPatch,
  revertAction,
  type ActionTarget,
  type MailAction,
  type UndoEntry,
} from './actions'

// Single level: a newer action replaces the older one's Undo. Overlapping
// actions complete independently, so the latest is whichever succeeded last.
let latest: UndoEntry | undefined

export async function runUndoable(a: MailAction, targets: ActionTarget[]): Promise<ActionTarget[]> {
  const { succeeded, failed, undo } = await applyWithPatch(a, targets)
  if (!succeeded.length) {
    if (!failed.length) return succeeded
    toast.error(`Couldn't ${actionVerb(a)}. Try again.`)
    return succeeded
  }
  latest = undo
  const done = ACTION_TEXT(a, succeeded.length)
  toast(failed.length ? `${done} · ${failed.length} failed` : done, {
    id: 'undo',
    duration: 6000,
    action: undo ? { label: 'Undo', onClick: () => void undoLatest() } : undefined,
  })
  return succeeded
}

export async function undoLatest(): Promise<void> {
  const entry = latest
  if (!entry) return
  latest = undefined
  const remaining = await revertAction(entry)
  if (remaining) {
    // Keep it retryable unless a newer action has taken the slot meanwhile.
    latest ??= remaining
    toast.error("Couldn't undo. Try again.")
    return
  }
  toast('Undone', { id: 'undo', duration: 2000 })
}

export async function runSilent(a: MailAction, targets: ActionTarget[]): Promise<void> {
  await applyAction(a, targets)
}
