import { sortBy, uniqBy } from 'es-toolkit'
import { CURRENT_EXTRACT_VERSION, mapLimit, type Feed, type RSSInfo, type ThreadMail } from './api/gmail'
import { debugLog } from './debugLog'

export interface EmailThread extends Feed, ThreadMail {
  // Address of the account whose inbox this thread is in.
  account: string
}

export interface GmailApi {
  checkLoginStatus: () => Promise<boolean>
  getAllRSS: () => Promise<RSSInfo[]>
  getThreadMail: (url: string) => Promise<ThreadMail>
  markAsRead: (url: string) => Promise<void>
  markAsUnread: (url: string) => Promise<void>
  archive: (url: string) => Promise<void>
  delete: (url: string) => Promise<void>
  markAsSpam: (url: string) => Promise<void>
}

// persistent service worker
// https://stackoverflow.com/questions/66618136/persistent-service-worker-in-chrome-extension#:~:text=%E2%AD%95%20Bug%20exploit%20in%20Chrome%20110%2B
export class StateManager {
  isLoggedIn: boolean = false
  // Signed-in accounts, in the order they were added.
  accounts: string[] = []
  threads: EmailThread[] = []
  notifiedEmails: Set<string> = new Set()
  viewedEmails: Set<string> = new Set()
  private pendingViews = new Map<string, Promise<void>>()

  constructor(private readonly api: GmailApi) {}

  private listeners: ((threads: EmailThread[]) => Promise<void>)[] = []
  on(cb: (threads: EmailThread[]) => Promise<void>) {
    this.listeners.push(cb)
  }
  off(cb: (threads: EmailThread[]) => Promise<void>) {
    this.listeners = this.listeners.filter((it) => it !== cb)
  }

  private async notify() {
    await this.restored
    // storage.local, not session: the popup would rather show last-known
    // state after a restart than nothing.
    await browser.storage.local.set({
      isLoggedIn: this.isLoggedIn,
      accounts: this.accounts,
      threads: this.threads,
    })
    for (const cb of this.listeners) {
      // Isolate each listener: this loop fans out to independent concerns
      // (badge update, notification, pushing 'refreshPopup' to the popup) -
      // one of them failing (e.g. pushing to the popup when its message
      // channel is in a bad state) must not abort the rest
      // or propagate back to notify()'s caller. Without this, a single
      // listener failing here turned mundane actions like markAsRead into
      // an apparent failure for the caller - the mutation itself (in-memory
      // state, storage write) had already fully succeeded by this point.
      try {
        await cb(this.threads)
      } catch (err) {
        await debugLog('notify: a listener failed ->', err)
      }
    }
    // Accumulate; fetchThreads prunes this to what Gmail still lists unread.
    // A mail acted on here leaves this.threads at once, but stays notified
    // until Gmail's feed drops it - so a failed or not-yet-applied action
    // doesn't re-notify it on the next poll, and a mail marked unread again
    // in Gmail after it left the feed is new again.
    this.threads.forEach((it) => this.notifiedEmails.add(it.url))
    // A separate write, after the replace above: this has to reflect *this*
    // batch's notifiedEmails, but the isLoggedIn/accounts/threads write above
    // has to happen before the listeners loop (it pushes a 'refreshPopup'
    // message - the popup re-reads storage.local right after receiving it,
    // so that data must already be current by then). notifiedEmails isn't
    // read by the popup, only by restore() at startup, so it's safe to
    // persist it after the fact instead.
    await browser.storage.local.set({
      notifiedEmails: Array.from(this.notifiedEmails),
    })
  }

  // Restores notifiedEmails from the last notify() call's storage write.
  // Without this, a fresh StateManager (every service worker respawn, which
  // is frequent under MV3) starts with an empty notifiedEmails - the same
  // still-unread thread then looks "new" again on every restart and gets
  // re-notified repeatedly until it's actually read, not just once.
  // The background doesn't await this before registering its listeners, so
  // everything that reads or writes notifiedEmails waits on it instead.
  //
  // Restore the whole inbox snapshot so a fresh worker can serve it offline.
  // The inbox cache only stores the list and cannot supply message bodies.
  private restored: Promise<void> = Promise.resolve()
  restore() {
    this.restored = browser.storage.local
      .get<{ notifiedEmails?: string[]; threads?: EmailThread[]; accounts?: string[]; isLoggedIn?: boolean }>(
        ['notifiedEmails', 'threads', 'accounts', 'isLoggedIn'],
      )
      .then(({ notifiedEmails, threads, accounts, isLoggedIn }) => {
        if (Array.isArray(notifiedEmails)) {
          this.notifiedEmails = new Set(notifiedEmails)
        }
        if (Array.isArray(threads)) {
          this.threads = threads
        }
        if (Array.isArray(accounts)) this.accounts = accounts
        if (typeof isLoggedIn === 'boolean') this.isLoggedIn = isLoggedIn
      })
    return this.restored
  }

  getNewThreads() {
    return this.threads.filter((it) => !this.notifiedEmails.has(it.url))
  }
  getUnreadThreads() {
    return this.threads.filter((it) => !this.viewedEmails.has(it.url) || this.pendingViews.has(it.url))
  }

  // One fetch at a time: two overlapping ones (a poll and the popup opening)
  // each merge into this.threads, and the one finishing last could bring back
  // what the other had just dropped. A fetch asked for meanwhile runs next.
  private fetching: Promise<void> = Promise.resolve()
  fetchThreads(force = false): Promise<void> {
    const run = this.fetching.then(() => this.fetchThreadsNow(force))
    this.fetching = run.catch(() => {})
    return run
  }

  private async fetchThreadsNow(force: boolean) {
    if (!navigator.onLine) {
      await debugLog('fetchThreads: skipped, offline')
      return
    }
    try {
      await this.restored
      const threadsBefore = this.threads
      const wasLoggedIn = this.isLoggedIn
      this.isLoggedIn = await this.api.checkLoginStatus()
      // Only changes: with no account this runs every poll, and would fill
      // the debug log with nothing else.
      if (this.isLoggedIn !== wasLoggedIn) await debugLog('fetchThreads: checkLoginStatus ->', this.isLoggedIn)
      if (!this.isLoggedIn) {
        // The last account was removed or needs a fresh sign-in.
        this.accounts = []
        this.threads = []
        await this.notify()
        return
      }
      const rssList = await this.api.getAllRSS()
      await debugLog(
        'fetchThreads: getAllRSS ->',
        rssList.map((rss) => ({ email: rss.email, feedCount: rss.feeds.length })),
      )
      this.accounts = rssList.map((rss) => rss.email)
      // An account whose inbox couldn't be read this time keeps what it had,
      // untouched, rather than looking empty.
      const failed = new Set(rssList.filter((rss) => rss.failed).map((rss) => rss.email))
      // Thread URLs carry the account (authuser), so one merged
      // list never confuses two accounts' threads. Feed entries are tagged
      // with their account here so the popup can label them.
      const feeds = rssList.flatMap((rss) => rss.feeds.map((it) => ({ ...it, account: rss.email })))
      // Every readable account's full feed.
      const feedUrls = new Set(feeds.map((it) => it.url))
      const failedUrls = new Set(this.threads.filter((t) => failed.has(t.account)).map((t) => t.url))
      // A viewed mail has left the unread feed but stays in the list below:
      // pruning it made it look new on every poll while it was open.
      this.notifiedEmails = new Set(
        [...this.notifiedEmails].filter(
          (url) => feedUrls.has(url) || failedUrls.has(url) || this.viewedEmails.has(url),
        ),
      )
      // Assembled in locals and written to this.threads only once complete:
      // the getThreadMail() calls below take hundreds of ms, and any action
      // arriving in that window calls notify(), which persists this.threads
      // to storage.local as-is. Assigning the half-built state up front made
      // a force refresh's persisted state a transient EMPTY list - viewed()
      // (fired by every mail click) wrote it out, the popup re-rendered with
      // zero threads, and DetailPage's "thread disappeared" effect bounced
      // the just-opened detail view straight back to the list.
      const keptThreads = force
        ? []
        : this.threads.filter(
            (t) =>
              // A thread extracted by other code is never usable, whatever else
              // is true of it: contentHtml is not a plain copy of the source, it
              // carries decisions made at extraction time (the dark-mode
              // background-image marker), so a copy produced by another version
              // can render wrong while the mail itself is byte-for-byte
              // unchanged. Keeping this
              // check makes the invariant explicit and self-healing - anything
              // that does not match, including a thread stored before the field
              // existed (undefined !== any version), is dropped - and it means a
              // future version bump needs no migration code.
              //
              // restore() brings back the threads a previous run persisted, so
              // after an extension update this is what drops the ones an older
              // version extracted; they're fetched again as new feed entries.
              //
              // Residual, reachable window: the popup reads threads straight out
              // of storage.local (lib/useMailQuery.ts), so between an update and
              // the background's first successful fetch it can still render
              // pre-update contentHtml - a background-image block rendered the
              // old way, if that is what the update fixed. That self-heals as
              // soon as the fetch lands and rewrites storage.
              //
              // Ordering consequence of sitting outside the viewed/modified
              // disjunction below: a stale thread that has already left the feed
              // is dropped rather than re-fetched, because newFeeds only holds
              // feed entries - unavoidable, there is nothing left to re-fetch it
              // from.
              t.extractVersion === CURRENT_EXTRACT_VERSION &&
              // A signed-out account's threads go, viewed or not.
              this.accounts.includes(t.account) &&
              // Keep read emails, and a failed account's as they were
              (this.viewedEmails.has(t.url) ||
                failed.has(t.account) ||
                // Keep unchanged emails
                feeds.find((it) => it.url === t.url)?.modified === t.modified),
          )
      const newFeeds = feeds.filter((it) => !keptThreads.find((t) => t.url === it.url))
      // Per thread: one mail that fails to fetch or parse must not hide the
      // rest. It isn't notified yet, so the next poll retries and notifies it.
      const details = await Promise.allSettled(newFeeds.map((it) => this.api.getThreadMail(it.url)))
      const newThreads = newFeeds.flatMap((it, i) => {
        const result = details[i]!
        if (result.status === 'rejected') {
          void debugLog('fetchThreads: thread failed ->', it.url, result.reason)
          return []
        }
        return [{ ...it, ...result.value } satisfies EmailThread]
      })
      // The inbox response can predate any action that completed during this
      // poll, including before getAllRSS returned.
      const currentUrls = new Set(this.threads.map((t) => t.url))
      const removedUrls = new Set(threadsBefore.filter((t) => !currentUrls.has(t.url)).map((t) => t.url))
      this.threads = uniqBy([...keptThreads, ...newThreads], (it) => it.url)
        .filter((t) => !removedUrls.has(t.url))
        .sort((a, b) => b.modified.localeCompare(a.modified))
      await debugLog('fetchThreads: done ->', this.threads.length, 'threads')
      // Not fire-and-forget: this used to be an unawaited call, which meant
      // a rejection here (e.g. the storage write failing) became a silent
      // unhandled rejection - fetchThreads would still log "done" and
      // return successfully while the popup-facing state never actually
      // got written. Exactly the shape of bug this whole file's debugLog
      // calls exist to catch, missed on this one call site.
      await this.notify()
    } catch (err) {
      await debugLog('fetchThreads: failed ->', err)
      throw err
    }
  }
  async clearViewed() {
    await this.restored
    this.threads = this.threads.filter((t) => !this.viewedEmails.has(t.url) || this.pendingViews.has(t.url))
    this.viewedEmails.clear()
    await this.notify()
  }

  async markAsRead(url: string) {
    await this.removeAll([url], (u) => this.api.markAsRead(u))
  }
  async markAsUnread(url: string) {
    await this.restored
    await this.pendingViews.get(url)?.catch(() => {})
    await this.api.markAsUnread(url)
    this.viewedEmails.delete(url)
    await this.notify()
  }
  async viewed(url: string) {
    await this.restored
    this.viewedEmails.add(url)
    const pending = this.pendingViews.get(url)
    if (pending) return pending
    const run = this.finishViewing(url)
    this.pendingViews.set(url, run)
    return run
  }
  private async finishViewing(url: string) {
    try {
      await Promise.resolve().then(() => this.api.markAsRead(url))
    } catch (err) {
      this.viewedEmails.delete(url)
      void debugLog('viewed: failed ->', err)
      void this.fetchThreads().catch(() => {})
      await this.notify()
      throw err
    } finally {
      this.pendingViews.delete(url)
    }
    if (!this.viewedEmails.has(url)) {
      // The popup closed while the request was in flight.
      this.threads = this.threads.filter((t) => t.url !== url)
    }
    await this.notify()
  }
  async markAllAsRead(urls: string[]) {
    await this.removeAll(urls, (url) => this.api.markAsRead(url))
  }
  async archiveAll(urls: string[]) {
    await this.removeAll(urls, (url) => this.api.archive(url))
  }
  async deleteAll(urls: string[]) {
    await this.removeAll(urls, (url) => this.api.delete(url))
  }
  private async removeAll(urls: string[], action: (url: string) => Promise<void>) {
    await this.restored
    const removed = new Set<string>()
    const failures: unknown[] = []
    await mapLimit([...new Set(urls)], 4, async (url) => {
      try {
        await action(url)
        removed.add(url)
      } catch (err) {
        failures.push(err)
      }
    })
    for (const url of removed) this.viewedEmails.delete(url)
    this.threads = this.threads.filter((t) => !removed.has(t.url))
    await this.notify()
    if (failures.length) {
      void debugLog('action failed ->', failures)
      void this.fetchThreads().catch(() => {})
      throw failures[0]
    }
  }
  async refresh() {
    this.viewedEmails.clear()
    await this.fetchThreads(true)
  }
  async archive(url: string) {
    await this.removeAll([url], (u) => this.api.archive(u))
  }
  async delete(url: string) {
    await this.removeAll([url], (u) => this.api.delete(u))
  }
  async markAsSpam(url: string) {
    await this.removeAll([url], (u) => this.api.markAsSpam(u))
  }
}
