import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { fakeBrowser } from '@webext-core/fake-browser'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { mailQueryKey } from '@/lib/useMailQuery'

vi.stubGlobal('browser', fakeBrowser)
// @webext-core/messaging's onMessage() checks for a `chrome` global directly
// (not just `browser`) when registering its listener.
vi.stubGlobal('chrome', fakeBrowser)

const { createAppRouter } = await import('../router')
const { bgMessager, popupMessager } = await import('@/lib/messager')

function makeThread(url: string) {
  return {
    url,
    title: 'Test',
    summary: 'summary',
    modified: '2025-06-03T05:42:00.000Z',
    author: { name: 'Test', email: 'test@test.com' },
    messages: [],
  }
}

describe('IndexPage', () => {
  beforeEach(async () => {
    fakeBrowser.reset()
    vi.spyOn(fakeBrowser.identity, 'getRedirectURL').mockReturnValue('https://x.extensions.allizom.org/')
  })

  it('lists each account in its own section, including one with nothing unread', async () => {
    await browser.storage.local.set({
      accounts: ['a@example.com', 'b@example.com'],
      threads: [
        { ...makeThread('a1'), title: 'For A', account: 'a@example.com' },
        { ...makeThread('a2'), title: 'Also for A', account: 'a@example.com' },
      ],
    })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await expect.element(screen.getByText('For A', { exact: true })).toBeVisible()
    const headers = [...document.querySelectorAll('section > h2')].map((it) => it.textContent)
    expect(headers).toEqual(['a@example.com2', 'b@example.com0'])
  })

  it('keeps Delete in the same position when the last email from a sender remains', async () => {
    const account = 'a@example.com'
    const threads = ['a1', 'a2'].map((url) => ({ ...makeThread(url), account }))
    await fakeBrowser.storage.local.set({ accounts: [account], threads })
    const send = vi.spyOn(bgMessager, 'sendMessage').mockImplementation(async () => {
      await fakeBrowser.storage.local.set({ threads: threads.slice(1) })
    })
    try {
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={createAppRouter(['/'])} />
        </QueryClientProvider>,
      )
      const row = (url: string) => screen.container.querySelector<HTMLElement>(`[data-mail-row="${url}"]`)
      const slots = () => row('a2')!.querySelector('[title="Delete (#)"]')!.parentElement!.childElementCount
      await vi.waitFor(() => expect(row('a2')).not.toBeNull())
      const before = slots()
      row('a1')!.focus()
      await screen.getByTitle('Delete (#)').first().click()
      await vi.waitFor(() => expect(row('a1')).toBeNull())
      expect(slots()).toBe(before)
    } finally {
      send.mockRestore()
    }
  })

  it("opens an account's own inbox from its heading, not the first account's", async () => {
    await browser.storage.local.set({ accounts: ['a@example.com', 'b@example.com'], threads: [] })
    const openTab = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never)
    vi.spyOn(window, 'close').mockImplementation(() => {})
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await screen.getByTitle('Open b@example.com in Gmail').click()
    expect(openTab).toHaveBeenCalledWith({ url: 'https://mail.google.com/mail/?authuser=b%40example.com#inbox' })
    // One button for "the" inbox would be ambiguous with two accounts.
    expect(document.querySelector('[title="Open in Gmail"]')).toBeNull()
  })

  it('opens the mail client in a tab from the header once signed in', async () => {
    await browser.storage.local.set({ accounts: ['a@example.com'], threads: [] })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    const link = screen.getByRole('link', { name: 'Open in tab' })
    await expect.element(link).toHaveAttribute('href', browser.runtime.getURL('/popup.html?view=tab'))
    await expect.element(link).toHaveAttribute('target', '_blank')
  })

  it('closes the popup once the mail client has opened in a tab', async () => {
    await browser.storage.local.set({ accounts: ['a@example.com'], threads: [] })
    const openTab = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never)
    const close = vi.spyOn(window, 'close').mockImplementation(() => {})
    openTab.mockClear()
    close.mockClear()
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await screen.getByRole('link', { name: 'Open in tab' }).click()
    expect(openTab).toHaveBeenCalledWith({ url: browser.runtime.getURL('/popup.html?view=tab') })
    await expect.poll(() => close.mock.calls.length).toBe(1)
  })

  it('brings an open mail tab forward rather than opening another', async () => {
    await browser.storage.local.set({ accounts: ['a@example.com'], threads: [] })
    const openTab = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never)
    const close = vi.spyOn(window, 'close').mockImplementation(() => {})
    const send = vi.spyOn(popupMessager, 'sendMessage').mockResolvedValue(true as never)
    openTab.mockClear()
    close.mockClear()
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await screen.getByRole('link', { name: 'Open in tab' }).click()
    await expect.poll(() => close.mock.calls.length).toBe(1)
    expect(send).toHaveBeenCalledWith('focusMailTab', undefined)
    expect(openTab).not.toHaveBeenCalled()
    send.mockRestore()
  })

  it('refresh button pulls fresh state directly instead of depending solely on the background push', async () => {
    // Regression test: the refresh button used to only send 'refreshThreads'
    // and wait for background's 'refreshPopup' push, which is lost if the
    // keepalive port is reconnecting at that instant. This mock writes fresh
    // state to storage but never pushes: the click handler must pull it.
    await browser.storage.local.set({ accounts: ['me@example.com'], threads: [makeThread('a')] })
    vi.spyOn(bgMessager, 'sendMessage').mockImplementation(async () => {
      await browser.storage.local.set({ accounts: ['me@example.com'], threads: [makeThread('b')] })
    })

    const queryClient = new QueryClient()
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    // Mount's useMailQuery should pick up the pre-seeded thread from storage
    // before any fetch runs.
    await vi.waitUntil(() => queryClient.getQueryData<any>(mailQueryKey)?.threads[0]?.url === 'a')

    await screen.getByTitle('Refresh').click()
    await vi.waitUntil(() => queryClient.getQueryData<any>(mailQueryKey)?.threads[0]?.url === 'b')
    expect(queryClient.getQueryData<any>(mailQueryKey)?.threads[0]?.url).toBe('b')
  })

  it('moves with j/k and archives the focused mail with e, then focuses the next', async () => {
    const threads = ['a', 'b', 'c'].map((url) => ({ ...makeThread(url), account: 'me@example.com' }))
    await browser.storage.local.set({ accounts: ['me@example.com'], threads })
    const send = vi.spyOn(bgMessager, 'sendMessage').mockImplementation(async (_type, data: any) => {
      // The background drops the archived thread.
      await browser.storage.local.set({ threads: threads.filter((it) => it.url !== data.url) })
    })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await expect.element(screen.getByText('Test').first()).toBeVisible()
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    const focused = () => document.activeElement?.getAttribute('data-mail-row')

    press('j')
    expect(focused()).toBe('a')
    press('j')
    press('j')
    press('k')
    expect(focused()).toBe('b')
    press('e')
    expect(send).toHaveBeenCalledWith('gmailAction', { cmd: 'archive', url: 'b' })
    await vi.waitUntil(() => focused() === 'c')
  })

  it('shows the toolbar (with Debug Log access) even when not logged in', async () => {
    // Regression test: the toolbar used to only render once mailQuery.data
    // had an email, so a separate "Debug Log" button had to be bolted onto
    // the logged-out screen just to keep it reachable. The toolbar is
    // unconditional now, so its own "More" menu (which has Debug Log)
    // works from the logged-out screen too.
    await browser.storage.local.set({ oauthClient: { clientId: 'cid' } })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await expect.element(screen.getByTitle('Refresh')).toBeInTheDocument()
    await expect.element(screen.getByText('Sign in with Google')).toBeInTheDocument()
  })

  it('walks through creating an OAuth client when there is none to sign in with', async () => {
    const send = vi.spyOn(bgMessager, 'sendMessage').mockResolvedValue(undefined as never)
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createAppRouter(['/'])} />
      </QueryClientProvider>,
    )
    await expect.element(screen.getByText('Set up your Google client')).toBeVisible()
    expect(screen.getByText('Sign in with Google').query()).toBeNull()
    await expect.element(screen.getByLabelText('Authorized redirect URI')).toHaveValue('https://x.extensions.allizom.org/')

    await screen.getByLabelText('Client ID').fill(' cid.apps.googleusercontent.com ')
    await screen.getByLabelText('Client secret').fill('sec')
    await screen.getByRole('button', { name: 'Save and sign in' }).click()
    expect(send).toHaveBeenCalledWith('setOAuthClient', { clientId: ' cid.apps.googleusercontent.com ', clientSecret: 'sec' })
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('addAccount', undefined))
  })
})
