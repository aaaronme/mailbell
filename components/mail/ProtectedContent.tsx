import { memo, useEffect, useMemo, useState } from 'react'
import root from 'react-shadow'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { createStyleSheets } from '@/lib/addStyle'
import { sanitizeMail, sanitizeStyles } from '@/lib/sanitizeMail'
import { settingsOptions } from '@/lib/settings'
import type { Message } from '@/lib/api/gmail'
import { useCorrespondents } from '@/lib/mail/correspondents'
import {
  isTrustedSender,
  LEGACY_TRUSTED_SENDERS_KEY,
  shouldShowRemote,
  trustedSenderKey,
  trustSender,
} from '@/lib/mail/remoteContent'
import { safeParts } from '@/lib/mail/safeText'
import { SafeLink } from './SafeLink'
import { useIsDark } from '@/lib/theme'
import { REASON_TEXT, type SuspicionReason } from '@/lib/mail/suspicion'

// react-shadow's `root` is proxied via an index signature, which under
// noUncheckedIndexedAccess types every property access as possibly
// undefined even though the proxy always returns a component.
const ShadowDiv = root.div as NonNullable<typeof root.div>

// Keep the popup theme visible around and through unpainted email content.
// These defaults give short messages a reading layout while letting authored
// HTML set its own colors, typography, and table sizes.
const READING_STYLE = `
  :host {
    display: block;
    min-width: 0;
    color: var(--foreground, #000);
  }
  .mail-body {
    overflow: auto;
    padding: 0.75rem 1rem;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }
  :where(p, pre) {
    margin-block: 0 0.8em;
  }
  :where(.mail-body > p:last-child, .mail-body > pre:last-child) {
    margin-block-end: 0;
  }
  :where(pre) {
    white-space: pre-wrap;
  }
  :where(img, video) {
    max-width: 100%;
    height: auto;
  }
  :where(a:any-link) {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 0.15em;
  }
`

const DARK_MODE_BRIGHTNESS = 1.5

export const DARK_MODE_RULES = `
  :host {
    /* Unstyled text starts black so the filter turns it white. The
       transparent surface lets the popup's color or gradient show through. */
    color: #000;
    filter: invert(1) hue-rotate(180deg) brightness(${DARK_MODE_BRIGHTNESS});
  }
  img, video, [data-email-bg] {
    /* Cancel the outer filter for artwork and text over a background image.
       The brightness adjustment goes first so the inversion pairs cancel. */
    filter: brightness(${1 / DARK_MODE_BRIGHTNESS}) invert(1) hue-rotate(180deg);
  }
  [data-email-bg] :is(img, video, [data-email-bg]) {
    filter: none;
  }
`

// `remote` is the only switch between the blocked and the unblocked rendering:
// both come from sanitizing the original html, never from the blocked one.
const MailContent = memo((props: { contentHtml: string; styles: string[]; remote: boolean }) => {
  const dark = useIsDark()
  const styleSheets = useMemo(() => {
    return createStyleSheets([
      READING_STYLE,
      ...props.styles.map((it) => sanitizeStyles(it, { remote: props.remote }).css),
      ...(dark ? [DARK_MODE_RULES] : []),
    ])
  }, [props.styles, props.remote, dark])
  const html = useMemo(
    () => sanitizeMail(props.contentHtml, { remote: props.remote }).html,
    [props.contentHtml, props.remote],
  )
  return (
    <ShadowDiv styleSheets={styleSheets}>
      <div className="mail-body" dangerouslySetInnerHTML={{ __html: html }} />
    </ShadowDiv>
  )
})

export function ProtectedContent(props: {
  account: string
  message: Message
  styles: string[]
  suspicion: SuspicionReason[]
}) {
  const { account, message, styles, suspicion } = props
  const queryClient = useQueryClient()
  const [formatted, setFormatted] = useState(false)
  // Per mail and per session; "Always show from this sender" is what persists.
  const [shownOnce, setShownOnce] = useState(false)
  const settings = useQuery(settingsOptions)
  const email = message.senderEmail.trim().toLowerCase()
  const storageKey = trustedSenderKey(account, email)
  const trustedKey = useMemo(() => ['trustedSender', storageKey], [storageKey])
  const trusted = useQuery({ queryKey: trustedKey, queryFn: () => isTrustedSender(account, email) })
  const correspondents = useCorrespondents(account)

  useEffect(() => {
    const onChange: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area === 'local' && (storageKey in changes || LEGACY_TRUSTED_SENDERS_KEY in changes)) {
        void queryClient.invalidateQueries({ queryKey: trustedKey })
      }
    }
    browser.storage.onChanged.addListener(onChange)
    return () => browser.storage.onChanged.removeListener(onChange)
  }, [queryClient, storageKey, trustedKey])

  // What a blocked rendering would hide, styles included: a mail whose only
  // remote content is in a <style> still gets the bar.
  const blocked = useMemo(
    () => sanitizeMail(message.contentHtml).blocked + styles.reduce((sum, it) => sum + sanitizeStyles(it).blocked, 0),
    [message.contentHtml, styles],
  )

  async function trust() {
    try {
      await trustSender(account, email)
      await queryClient.invalidateQueries({ queryKey: trustedKey })
    } catch (err) {
      console.error(err)
      toast.error(`Could not save: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // A sender you trust can still look like someone else, which is all these
  // two say; Spam and failed sender checks hold whoever it is.
  const trustable = !!email && suspicion.every((it) => it === 'name-spoof' || it === 'lookalike')
  if (suspicion.length > 0 && !formatted && !(trustable && trusted.data)) {
    return (
      <div className="flex flex-col gap-2">
        <div className="text-xs font-medium">{suspicion.map((it) => REASON_TEXT[it]).join('. ')}</div>
        <pre className="whitespace-pre-wrap wrap-anywhere px-4 py-3 font-sans leading-relaxed">
          {safeParts(message.contentHtml).map((it, i) =>
            typeof it === 'string' ? it : <SafeLink key={i} text={it.text} href={it.href} />,
          )}
        </pre>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setFormatted(true)}>
            Show formatted
          </Button>
          {trustable && (
            <Button size="sm" variant="ghost" onClick={trust}>
              Always show from this sender
            </Button>
          )}
        </div>
      </div>
    )
  }

  const remote =
    shouldShowRemote(settings.data?.remoteImages ?? 'ask', {
      trusted: !!trusted.data,
      repliedTo: !!correspondents.data?.has(email),
    }) || shownOnce
  return (
    <>
      {blocked > 0 && !remote && (
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-foreground/60">
          <span className="mr-auto">Images are hidden to protect your privacy</span>
          <Button size="sm" variant="ghost" onClick={() => setShownOnce(true)}>
            Show images
          </Button>
          {trustable && (
            <Button size="sm" variant="ghost" onClick={trust}>
              Always show from this sender
            </Button>
          )}
        </div>
      )}
      <MailContent contentHtml={message.contentHtml} styles={styles} remote={remote} />
    </>
  )
}
