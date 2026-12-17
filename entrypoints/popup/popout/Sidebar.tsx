import { useState } from 'react'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import {
  BookmarkIcon, ChevronDownIcon, ChevronRightIcon, FileTextIcon, InboxIcon, LayersIcon, PlusIcon,
  SendIcon, SettingsIcon, ShieldAlertIcon, StarIcon, TagIcon, Trash2Icon, type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { addAccount } from '@/lib/accounts'
import { OAuthError } from '@/lib/auth/oauth'
import { useAccounts } from '@/lib/useAccounts'
import { useLabels, useSummedLabels } from '@/lib/mail/queries'
import { labelTree, SYSTEM_FOLDERS, type LabelNode, type SystemFolder } from '@/lib/mail/folders'
import { cn } from '@/lib/utils'
import { validateMailSearch } from './mailSearch'

const route = getRouteApi('/mail')

// The system folders the sidebar shows an unread count on; listLabels fetches
// counts for the categories too, but those show on the list's tabs.
const SIDEBAR_COUNTED = new Set(['INBOX', 'SPAM', 'DRAFT'])

const ROW = 'glass-interactive glass-row flex h-8 w-full min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3 text-left text-sm transition-colors'
const FOLDER_ICONS: Record<SystemFolder, LucideIcon> = {
  INBOX: InboxIcon,
  STARRED: StarIcon,
  SENT: SendIcon,
  DRAFT: FileTextIcon,
  ALL: LayersIcon,
  SPAM: ShieldAlertIcon,
  TRASH: Trash2Icon,
  IMPORTANT: BookmarkIcon,
}

function Entry({
  active,
  onClick,
  count,
  folder,
  indent = 0,
  icon: Icon,
  children,
}: {
  active: boolean
  onClick: () => void
  count?: number
  folder?: string
  // Levels of 12px, for nested labels.
  indent?: number
  icon?: LucideIcon
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      data-folder={folder}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      style={indent ? { paddingLeft: 12 + indent * 12 } : undefined}
      className={cn(ROW, active ? 'glass-selection font-medium' : 'text-foreground/75 hover:bg-foreground/5 hover:text-foreground')}
    >
      {Icon && <Icon aria-hidden className="size-4 shrink-0 text-foreground/65" />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {!!count && (
        <>
          <span aria-hidden className="text-xs text-foreground/60 tabular-nums">
            {count}
          </span>
          <span className="sr-only">, {count} unread</span>
        </>
      )}
    </button>
  )
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const search = route.useSearch()
  const navigate = useNavigate({ from: '/mail' })
  const { data: accounts = [] } = useAccounts()
  const inboxCounts = useSummedLabels(accounts.map((it) => it.email)).find((it) => it.id === 'INBOX')?.threadsUnread

  // Dropping q and thread: a new folder starts a fresh list.
  const open = (account: string, folder: string) => {
    void navigate({ to: '/mail', search: validateMailSearch({ account, folder }) })
    onNavigate?.()
  }

  return (
    <nav data-testid="sidebar" aria-label="Mailboxes" className="flex min-h-full flex-col px-2.5 py-2">
      <div className="flex items-center gap-2.5 px-2 pt-1 pb-3">
        <img src="/icon/48.png" alt="" className="size-6" />
        <span className="font-medium">Mailbell</span>
      </div>
      <Entry
        active={search.account === 'all' && search.folder === 'INBOX'}
        count={inboxCounts}
        icon={LayersIcon}
        onClick={() => open('all', 'INBOX')}
      >
        All inboxes
      </Entry>
      {accounts.map(({ email }) => (
        <AccountSection key={email} email={email} search={search} open={open} />
      ))}
      <div className="mt-auto flex flex-col pt-3">
        <Button
          variant="ghost"
          className="justify-start px-3"
          onClick={() => {
            void navigate({ to: '/settings' })
            onNavigate?.()
          }}
        >
          <SettingsIcon /> Settings
        </Button>
        <Button variant="ghost" className="justify-start px-3" onClick={() => void addAccount()}>
          <PlusIcon /> Add account
        </Button>
      </div>
    </nav>
  )
}

function AccountSection({
  email,
  search,
  open,
}: {
  email: string
  search: { account: string; folder: string }
  open: (account: string, folder: string) => void
}) {
  const [expanded, setExpanded] = useState(true)
  const labels = useLabels(email)

  const countOf = (id: string) => labels.data?.find((it) => it.id === id)?.threadsUnread
  const isActive = (folder: string) => search.account === email && search.folder === folder

  return (
    <section data-account={email} className="mt-3">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex h-8 w-full cursor-pointer items-center gap-1 px-2.5 text-left text-xs text-foreground/60 transition-colors hover:text-foreground"
      >
        {expanded ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
        <span className="truncate">{email}</span>
      </button>
      {labels.error instanceof OAuthError && (
        <Button variant="ghost" size="sm" className="mx-3" onClick={() => void addAccount(email)}>
          Reconnect
        </Button>
      )}
      {labels.isError && !(labels.error instanceof OAuthError) && (
        <div className="flex items-center gap-2 px-3 text-xs text-foreground/40">
          Couldn't load labels
          <Button variant="ghost" size="sm" onClick={() => void labels.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {expanded && (
        <>
          {SYSTEM_FOLDERS.map(({ id, name }) => (
            <Entry
              key={id}
              folder={id}
              icon={FOLDER_ICONS[id]}
              active={isActive(id)}
              count={SIDEBAR_COUNTED.has(id) ? countOf(id) : undefined}
              onClick={() => open(email, id)}
            >
              {name}
            </Entry>
          ))}
          {labelTree(labels.data ?? []).map((node) => (
            <LabelRow
              key={node.path}
              node={node}
              depth={0}
              isActive={isActive}
              countOf={countOf}
              onOpen={(id) => open(email, id)}
            />
          ))}
        </>
      )}
    </section>
  )
}

function LabelRow({
  node,
  depth,
  isActive,
  countOf,
  onOpen,
}: {
  node: LabelNode
  depth: number
  isActive: (folder: string) => boolean
  countOf: (id: string) => number | undefined
  onOpen: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(true)
  const hasChildren = node.children.length > 0
  const active = !!node.id && isActive(node.id)
  return (
    <>
      <div className="relative flex items-center">
        {hasChildren && (
          <button
            type="button"
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.name}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            style={{ left: depth * 12 }}
            className="absolute z-10 flex h-8 w-3 cursor-pointer items-center justify-center text-foreground/60 transition-colors hover:text-foreground"
          >
            {expanded ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
          </button>
        )}
        <Entry
          active={active}
          indent={depth}
          count={node.id ? countOf(node.id) : undefined}
          // A prefix-only parent has no mail of its own; it just folds its children.
          onClick={() => (node.id ? onOpen(node.id) : setExpanded(!expanded))}
        >
          <span className="flex items-center gap-2">
            {node.color && (
              // design-exempt: Gmail label color
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: node.color.backgroundColor }} />
            )}
            {!node.color && <TagIcon aria-hidden className="size-3.5 shrink-0 text-foreground/60" />}
            <span className="truncate">{node.name}</span>
          </span>
        </Entry>
      </div>
      {hasChildren &&
        expanded &&
        node.children.map((child) => (
          <LabelRow
            key={child.path}
            node={child}
            depth={depth + 1}
            isActive={isActive}
            countOf={countOf}
            onOpen={onOpen}
          />
        ))}
    </>
  )
}
