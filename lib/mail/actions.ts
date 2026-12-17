import type { InfiniteData } from '@tanstack/react-query'
import { mapLimit } from '../api/gmail'
import { getThreadMessageLabels, modifyMessage, modifyThread, setThreadTrashed, type ThreadRow } from '../api/mailbox'
import { bgMessager } from '../messager'
import { queryClient } from '../queryClient'
import { mailKeys } from './queries'
import type { listQuery } from './folders'

export type MailAction =
  | { kind: 'archive' | 'trash' | 'restore' | 'spam' | 'notSpam' | 'read' | 'unread' | 'star' | 'unstar' }
  | { kind: 'label'; labelId: string; name: string }
  | { kind: 'unlabel'; labelId: string; name: string }
  // Adds labelId and removes `from`, the label of the folder the thread is in.
  | { kind: 'move'; labelId: string; name: string; from: string }

export interface ActionTarget {
  account: string
  threadId: string
  url: string
}

type Page = { rows: ThreadRow[]; nextPageToken?: string }
export type ListData = InfiniteData<Page, string | undefined>

export function labelOps(a: MailAction): LabelOps | 'trash' | 'untrash' {
  switch (a.kind) {
    case 'archive':
      return { add: [], remove: ['INBOX'] }
    case 'trash':
      return 'trash'
    case 'restore':
      return 'untrash'
    case 'spam':
      return { add: ['SPAM'], remove: ['INBOX'] }
    case 'notSpam':
      return { add: ['INBOX'], remove: ['SPAM'] }
    case 'read':
      return { add: [], remove: ['UNREAD'] }
    case 'unread':
      return { add: ['UNREAD'], remove: [] }
    case 'star':
      return { add: ['STARRED'], remove: [] }
    case 'unstar':
      return { add: [], remove: ['STARRED'] }
    case 'label':
      return { add: [a.labelId], remove: [] }
    case 'unlabel':
      return { add: [], remove: [a.labelId] }
    case 'move':
      return { add: [a.labelId], remove: [a.from] }
  }
}

// Past-tense toast text and the imperative for the error toast, side by side.
const ACTION_WORDS: Record<MailAction['kind'], (a: MailAction) => { text: string; verb: string }> = {
  archive: () => ({ text: 'Archived', verb: 'archive' }),
  trash: () => ({ text: 'Moved to Trash', verb: 'delete' }),
  restore: () => ({ text: 'Restored', verb: 'restore' }),
  spam: () => ({ text: 'Marked as spam', verb: 'mark as spam' }),
  notSpam: () => ({ text: 'Moved to Inbox', verb: 'move to Inbox' }),
  read: () => ({ text: 'Marked as read', verb: 'mark as read' }),
  unread: () => ({ text: 'Marked as unread', verb: 'mark as unread' }),
  star: () => ({ text: 'Starred', verb: 'star' }),
  unstar: () => ({ text: 'Unstarred', verb: 'unstar' }),
  label: (a) => ({ text: `Labeled "${nameOf(a)}"`, verb: 'label' }),
  unlabel: (a) => ({ text: `Removed "${nameOf(a)}"`, verb: 'remove the label' }),
  move: (a) => ({ text: `Moved to "${nameOf(a)}"`, verb: 'move' }),
}

const nameOf = (a: MailAction) => ('name' in a ? a.name : '')

export function ACTION_TEXT(a: MailAction, count: number): string {
  const { text } = ACTION_WORDS[a.kind](a)
  return count > 1 ? `${text} · ${count} conversations` : text
}

export const actionVerb = (a: MailAction): string => ACTION_WORDS[a.kind](a).verb

export function removesFromFolder(a: MailAction, folder: string): boolean {
  switch (a.kind) {
    // Archiving drops only INBOX: Starred, labels and Sent still hold the thread.
    case 'archive':
      return folder === 'INBOX'
    case 'trash':
      return folder !== 'TRASH'
    case 'spam':
      return folder !== 'SPAM'
    case 'restore':
      return folder === 'TRASH'
    case 'notSpam':
      return folder === 'SPAM'
    case 'move':
      return folder === a.from && folder !== a.labelId
    case 'unlabel':
      return folder === a.labelId
    default:
      return false
  }
}

// What a row that stays in its list should show afterwards.
function cacheOps(a: MailAction): LabelOps {
  const ops = labelOps(a)
  if (ops === 'trash') return { add: ['TRASH'], remove: ['INBOX'] }
  if (ops === 'untrash') return { add: ['INBOX'], remove: ['TRASH'] }
  return ops
}

export interface LabelOps {
  add: string[]
  remove: string[]
}

const patchLabels = (labelIds: string[], { add, remove }: LabelOps) => [
  ...new Set([...labelIds.filter((it) => !remove.includes(it)), ...add]),
]

export const LIST = ['mail', 'list'] as const

// What patchCache changed, per list key, for the action's own rows only, so
// rollback and undo never touch rows another action has since changed.
interface RowRecord {
  row: ThreadRow
  removed?: { page: number; index: number }
}
interface Patch {
  lists: [readonly unknown[], RowRecord[]][]
  threads: [readonly unknown[], { labelIds: string[] } | undefined][]
}

export const idOf = (it: { account: string; threadId: string }) => `${it.account}\n${it.threadId}`

// Applies ops to the cached rows in ids, in every list and in the open
// threads, dropping each row from the lists `drops` says it left (given the
// patched row and the list's key). Shared with live updates.
export function patchRows(
  ids: Set<string>,
  ops: LabelOps,
  drops: (row: ThreadRow, key: readonly unknown[]) => boolean,
): Patch['lists'] {
  const lists: Patch['lists'] = []
  for (const [key, data] of queryClient.getQueriesData<ListData>({ queryKey: LIST })) {
    if (!data) continue
    const records: RowRecord[] = []
    const pages = data.pages.map((page, p) => ({
      ...page,
      rows: page.rows.flatMap((r, index) => {
        if (!ids.has(idOf(r))) return [r]
        const next = { ...r, labelIds: patchLabels(r.labelIds, ops) }
        const remove = drops(next, key)
        records.push(remove ? { row: r, removed: { page: p, index } } : { row: r })
        return remove ? [] : [next]
      }),
    }))
    if (!records.length) continue
    lists.push([key, records])
    queryClient.setQueryData<ListData>(key, { ...data, pages })
  }
  for (const [key, open] of queryClient.getQueriesData<{ labelIds: string[] }>({ queryKey: ['mail', 'thread'] })) {
    if (open && ids.has(idOf({ account: String(key[2]), threadId: String(key[3]) }))) {
      queryClient.setQueryData(key, { ...open, labelIds: patchLabels(open.labelIds, ops) })
    }
  }
  return lists
}

function patchCache(action: MailAction, targets: ActionTarget[]): Patch {
  const threads = targets.flatMap((target) =>
    queryClient.getQueriesData<{ labelIds: string[] }>({ queryKey: mailKeys.thread(target.account, target.threadId) }),
  )
  const ops = cacheOps(action)
  const lists = patchRows(new Set(targets.map(idOf)), ops, (_, key) => {
    const query = key[4] as ReturnType<typeof listQuery> | undefined
    if (query?.q) {
      return action.kind === 'trash' || action.kind === 'spam' ||
        (action.kind === 'read' && query.labelIds.includes('UNREAD'))
    }
    return removesFromFolder(action, String(key[3])) ||
      !!query?.labelIds.some((label) => ops.remove.includes(label) && !ops.add.includes(label))
  })
  return { lists, threads }
}

const idFromThreadKey = (key: readonly unknown[]) => idOf({ account: String(key[2]), threadId: String(key[3]) })

function restorePatch(action: MailAction, patch: Patch, targets: ActionTarget[]) {
  const ids = new Set(targets.map(idOf))
  const ops = cacheOps(action)
  const touched = new Set([...ops.add, ...ops.remove])
  const restoreLabels = (current: string[], before: string[]) => [
    ...current.filter((label) => !touched.has(label)),
    ...before.filter((label) => touched.has(label)),
  ]
  for (const [key, records] of patch.lists) {
    const selected = records.filter(({ row }) => ids.has(idOf(row)))
    const data = queryClient.getQueryData<ListData>(key)
    if (!data || !selected.length) continue
    const pages = data.pages.map((page) => ({ ...page, rows: [...page.rows] }))
    const present = new Set(pages.flatMap((page) => page.rows.map(idOf)))
    for (const { row, removed } of selected) {
      const id = idOf(row)
      if (present.has(id)) {
        for (const page of pages) {
          page.rows = page.rows.map((r) => (idOf(r) === id ? { ...r, labelIds: restoreLabels(r.labelIds, row.labelIds) } : r))
        }
      } else if (removed && pages.length) {
        const page = pages[Math.min(removed.page, pages.length - 1)]!
        page.rows.splice(Math.min(removed.index, page.rows.length), 0, row)
        present.add(id)
      }
    }
    queryClient.setQueryData<ListData>(key, { ...data, pages })
  }
  for (const [key, before] of patch.threads) {
    if (!before || !ids.has(idFromThreadKey(key))) continue
    queryClient.setQueryData<{ labelIds: string[] }>(key, (current) =>
      current && { ...current, labelIds: restoreLabels(current.labelIds, before.labelIds) },
    )
  }
}

interface UndoOperation {
  target: ActionTarget
  run: () => Promise<void>
}

export interface UndoEntry {
  action: MailAction
  patch: Patch
  operations: UndoOperation[]
}

// Serialize changes within a thread so a second action takes its Undo snapshot
// after the first mutation settles. Different threads can run in parallel.
const pending = new Map<string, Promise<unknown>>()

async function runInOrder<T>(target: ActionTarget, work: () => Promise<T>): Promise<T> {
  const id = idOf(target)
  const run = Promise.resolve(pending.get(id)).catch(() => {}).then(work)
  pending.set(id, run)
  try {
    return await run
  } finally {
    if (pending.get(id) === run) pending.delete(id)
  }
}

async function settle<T, R>(items: T[], work: (item: T) => Promise<R>) {
  return mapLimit(items, 4, async (item) => {
    try {
      return { ok: true, item, result: await work(item) } as const
    } catch (error) {
      return { ok: false, item, error } as const
    }
  })
}

async function changeThread(action: MailAction, target: ActionTarget, canUndo: boolean): Promise<UndoOperation | undefined> {
  const ops = labelOps(action)
  const { account, threadId } = target
  if (typeof ops === 'string') {
    const trashed = ops === 'trash'
    await setThreadTrashed(account, threadId, trashed)
    return canUndo ? { target, run: () => setThreadTrashed(account, threadId, !trashed) } : undefined
  }
  if (!canUndo) {
    await modifyThread(account, threadId, ops.add, ops.remove)
    return
  }

  const before = await getThreadMessageLabels(account, threadId)
  const changes = before.flatMap(({ id, labelIds }) => {
    const add = ops.remove.filter((label) => labelIds.includes(label) && !ops.add.includes(label))
    const remove = ops.add.filter((label) => !labelIds.includes(label))
    return add.length || remove.length ? [{ id, add, remove }] : []
  })
  if (!changes.length) return
  await modifyThread(account, threadId, ops.add, ops.remove)
  return {
    target,
    run: async () => {
      for (const { id, add, remove } of changes) await modifyMessage(account, id, add, remove)
    },
  }
}

function invalidateFor(targets: ActionTarget[]) {
  void queryClient.invalidateQueries({ queryKey: LIST })
  for (const target of targets) {
    void queryClient.invalidateQueries({ queryKey: mailKeys.thread(target.account, target.threadId) })
  }
}

const poll = () => bgMessager.sendMessage('poll').catch(() => {})

export async function applyWithPatch(action: MailAction, targets: ActionTarget[], canUndo = true) {
  const unique = [...new Map(targets.map((target) => [idOf(target), target])).values()]
  // A bulk operation keeps its rows in view until each outcome is known.
  const optimistic = unique.length === 1 ? patchCache(action, unique) : undefined
  const results = await settle(unique, (target) => runInOrder(target, () => changeThread(action, target, canUndo)))
  const succeeded = results.filter((result) => result.ok).map(({ item }) => item)
  const failed = results.filter((result) => !result.ok)
  const patch = optimistic ?? patchCache(action, succeeded)
  if (failed.length) {
    const failedTargets = failed.map(({ item }) => item)
    if (optimistic) restorePatch(action, optimistic, failedTargets)
    invalidateFor(failedTargets)
  }
  if (succeeded.length) void poll()
  const operations = results.flatMap((result) => result.ok && result.result ? [result.result] : [])
  const undo: UndoEntry | undefined = operations.length ? { action, patch, operations } : undefined
  return { succeeded, failed, undo }
}

export async function applyAction(action: MailAction, targets: ActionTarget[]): Promise<void> {
  const { failed } = await applyWithPatch(action, targets, false)
  if (failed.length) throw failed[0]!.error
}

export async function revertAction(entry: UndoEntry): Promise<UndoEntry | undefined> {
  const { action, patch, operations } = entry
  const targets = operations.map(({ target }) => target)
  restorePatch(action, patch, targets)
  const results = await settle(operations, ({ target, run }) => runInOrder(target, run))
  const remaining = results.filter((result) => !result.ok).map(({ item }) => item)
  if (remaining.length) patchCache(action, remaining.map(({ target }) => target))
  invalidateFor(targets)
  if (remaining.length < operations.length) void poll()
  return remaining.length ? { ...entry, operations: remaining } : undefined
}
