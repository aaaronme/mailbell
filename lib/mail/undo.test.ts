import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessToken } from '../auth/oauth'
import { setTokenSource } from '../api/gmail'

vi.mock('@/lib/messager', () => ({ bgMessager: { sendMessage: vi.fn(async () => undefined) } }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))

import type { ThreadRow } from '../api/mailbox'

const row = (threadId: string) => ({ account: 'me@gmail.com', threadId, url: 'u', labelIds: ['INBOX'] }) as ThreadRow

const target = (threadId: string) => ({ account: 'me@gmail.com', threadId, url: 'u' + threadId })

describe('undo', () => {
  let undo: typeof import('./undo')
  let queryClient: typeof import('../queryClient').queryClient
  let mailKeys: typeof import('./queries').mailKeys
  const listKey = () => mailKeys.list('me@gmail.com', 'INBOX', { labelIds: ['INBOX'], includeSpamTrash: false })
  const ids = () =>
    queryClient.getQueryData<{ pages: { rows: ThreadRow[] }[] }>(listKey())!.pages.flatMap((p) => p.rows.map((r) => r.threadId))
  let toast: typeof import('sonner').toast
  let fetchMock: ReturnType<typeof vi.fn>
  const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string))

  beforeEach(async () => {
    undo = await import('./undo')
    ;({ queryClient } = await import('../queryClient'))
    ;({ mailKeys } = await import('./queries'))
    queryClient.clear()
    ;({ toast } = await import('sonner'))
    vi.mocked(toast).mockClear()
    vi.mocked(toast.error).mockClear()
    setTokenSource(async () => 'T')
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({})
      const id = new URL(input).pathname.split('/').at(-1)
      return Response.json({ messages: [{ id: `m${id}`, labelIds: ['INBOX'] }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    // The module keeps the latest entry between tests.
    await undo.undoLatest()
    fetchMock.mockClear()
    vi.mocked(toast).mockClear()
  })
  afterEach(() => {
    setTokenSource(getAccessToken)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('offers Undo after success', async () => {
    await undo.runUndoable({ kind: 'archive' }, [target('A')])
    expect(toast).toHaveBeenCalledWith(
      'Archived',
      expect.objectContaining({ id: 'undo', duration: 6000, action: expect.objectContaining({ label: 'Undo' }) }),
    )
  })

  it('resolves true on success and false when it rolled back', async () => {
    expect(await undo.runUndoable({ kind: 'archive' }, [target('A')])).toEqual([target('A')])
    fetchMock.mockResolvedValue(new Response('no', { status: 500 }))
    expect(await undo.runUndoable({ kind: 'archive' }, [target('A')])).toEqual([])
  })

  it('offers no undo after a failed action', async () => {
    fetchMock.mockResolvedValue(new Response('no', { status: 500 }))
    await undo.runUndoable({ kind: 'archive' }, [target('A')])
    expect(toast.error).toHaveBeenCalledWith("Couldn't archive. Try again.")
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('undoes only the latest', async () => {
    await undo.runUndoable({ kind: 'archive' }, [target('A')])
    await undo.runUndoable({ kind: 'star' }, [target('B')])
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/messages/mB/modify')
    expect(bodies()[0]).toEqual({ addLabelIds: [], removeLabelIds: ['STARRED'] })
    expect(toast).toHaveBeenLastCalledWith('Undone', { id: 'undo', duration: 2000 })
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('undoes a bulk action as one group', async () => {
    await undo.runUndoable({ kind: 'archive' }, [target('A'), target('B')])
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(bodies().every((b) => b.addLabelIds.includes('INBOX'))).toBe(true)
  })

  it('undoes Read only for messages that were unread before the action', async () => {
    fetchMock.mockImplementation(async (input: string, init: RequestInit) => {
      if (init?.method === 'POST') return Response.json({})
      const id = new URL(input).pathname.split('/').at(-1)
      return Response.json({ messages: id === 'A'
        ? [{ id: 'mA', labelIds: ['INBOX'] }]
        : [{ id: 'mB1', labelIds: ['INBOX', 'UNREAD'] }, { id: 'mB2', labelIds: ['INBOX'] }],
      })
    })
    await undo.runUndoable({ kind: 'read' }, [target('A'), target('B')])
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/messages/mB1/modify')
    expect(bodies()[0]).toEqual({ addLabelIds: ['UNREAD'], removeLabelIds: [] })
  })

  it('waits for a partial Delete and offers Undo only for the success', async () => {
    const late = Promise.withResolvers<Response>()
    const rejected = Promise.withResolvers<Response>()
    queryClient.setQueryData(listKey(), { pages: [{ rows: [row('A'), row('B')] }], pageParams: [undefined] })
    fetchMock.mockImplementation((input: string) => String(input).includes('/threads/A/') ? late.promise : rejected.promise)
    const done = undo.runUndoable({ kind: 'trash' }, [target('A'), target('B')])
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    rejected.resolve(new Response('no', { status: 500 }))
    const settledEarly = await Promise.race([
      done.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 30)),
    ])
    late.resolve(Response.json({}))
    expect(await done).toEqual([target('A')])
    expect(settledEarly).toBe(false)
    expect(ids()).toEqual(['B'])
    expect(toast).toHaveBeenCalledWith('Moved to Trash · 1 failed', expect.objectContaining({ action: expect.anything() }))

    fetchMock.mockClear()
    fetchMock.mockResolvedValue(Response.json({}))
    await undo.undoLatest()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/threads/A/untrash')
    expect(ids()).toEqual(['A', 'B'])
  })

  it('runSilent shows no toast and leaves the latest alone', async () => {
    await undo.runUndoable({ kind: 'archive' }, [target('A')])
    vi.mocked(toast).mockClear()
    await undo.runSilent({ kind: 'read' }, [target('B')])
    expect(toast).not.toHaveBeenCalled()
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/messages/mA/modify')
  })

  it('undo puts the row back at its old position before the API answers', async () => {
    queryClient.setQueryData(listKey(), { pages: [{ rows: [row('A'), row('B'), row('C')] }], pageParams: [undefined] })
    await undo.runUndoable({ kind: 'archive' }, [target('B')])
    expect(ids()).toEqual(['A', 'C'])
    let release!: (r: Response) => void
    fetchMock.mockImplementation(() => new Promise<Response>((res) => (release = res)))
    const done = undo.undoLatest()
    await vi.waitFor(() => expect(ids()).toEqual(['A', 'B', 'C']))
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    release(Response.json({}))
    await done
  })

  it('keeps the entry after a failed undo so a retry works', async () => {
    queryClient.setQueryData(listKey(), { pages: [{ rows: [row('A'), row('B')] }], pageParams: [undefined] })
    await undo.runUndoable({ kind: 'archive' }, [target('A')])
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await undo.undoLatest()
    expect(toast.error).toHaveBeenCalledWith("Couldn't undo. Try again.")
    expect(ids()).toEqual(['B'])
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a failed action keeps the previous latest', async () => {
    await undo.runUndoable({ kind: 'archive' }, [target('A')])
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await undo.runUndoable({ kind: 'star' }, [target('B')])
    fetchMock.mockClear()
    await undo.undoLatest()
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/messages/mA/modify')
  })
})
