'use client';

import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ListIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type AiConversation } from '@exocortex/contracts';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
} from '@exocortex/ui';

import {
  useAiConversation,
  useArchiveAiConversation,
  usePanelConversations,
} from '@/lib/api/ai-queries';
import { useRelativeTime } from '@/lib/relative-time';

import { ConversationRenameDialog } from './conversation-rename-dialog';
import { switcherRows } from './conversation-switcher-rows';
import { useConversationTitle } from './use-conversation-title';

export interface ConversationSwitcherProps {
  workspaceId: string;
  activeConversationId: string | null;
  onSelect: (conversationId: string | null) => void;
  onCreateNew: () => void;
}

/** How long the search box waits after the last keystroke before it asks. */
const SEARCH_DELAY_MS = 250;

/**
 * Keys the search box keeps for itself. An open Base UI menu consumes every
 * character key for its typeahead, so without this the box never receives a
 * keystroke; the arrows, Escape and Tab still go to the menu, which is how the
 * list is reached from the box and the menu closed.
 */
const KEYS_FOR_THE_MENU = new Set(['ArrowDown', 'ArrowUp', 'Escape', 'Tab']);

/**
 * Dropdown to switch between, rename and archive conversations, plus start a
 * new one.
 *
 * Five at a time (issue #69): a dropdown is for "the one I was just in", and
 * `/chats`, which this menu links to, is where the history is read. Since
 * issue #377 it is no dead end either: "Mehr anzeigen" loads the next five,
 * the box at the top finds any of the workspace's chats by its title, and the
 * open chat is always listed, also when it is older than the first five.
 *
 * The open chat is marked the way every "you are here" is (issue #349):
 * `accent-strong` that a hover does not wash out, full weight, a check mark so
 * it does not rest on colour alone, and `aria-current` for a screen reader.
 */
export function ConversationSwitcher({
  workspaceId,
  activeConversationId,
  onSelect,
  onCreateNew,
}: ConversationSwitcherProps) {
  const t = useTranslations('ai.conversations');
  const titleOf = useConversationTitle();
  const formatRelativeTime = useRelativeTime();
  const archiveConversation = useArchiveAiConversation();

  const [menuOpen, setMenuOpen] = React.useState(false);
  const [renaming, setRenaming] = React.useState<AiConversation | null>(null);
  const [query, setQuery] = React.useState('');
  const [title, setTitle] = React.useState('');
  const searchRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setTitle(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const conversations = usePanelConversations(workspaceId, title);
  // The open chat may be older than anything loaded: the panel reads it
  // anyway, so this is the cache, not another request.
  const openConversation = useAiConversation(activeConversationId);
  const searching = title.length > 0;
  const loaded = React.useMemo(
    () => conversations.data?.pages.flatMap((page) => page.conversations) ?? [],
    [conversations.data],
  );
  const activeDetail =
    openConversation.data?.conversation.id === activeConversationId
      ? openConversation.data.conversation
      : null;
  const active =
    loaded.find((conversation) => conversation.id === activeConversationId) ?? activeDetail;
  const rows = switcherRows({ loaded, active, searching });

  const changeOpen = (next: boolean): void => {
    setMenuOpen(next);
    if (!next) {
      setQuery('');
      setTitle('');
      return;
    }
    // With a mouse or a keyboard the box takes the typing straight away; on a
    // touch screen it waits for a tap, so opening the list does not throw up
    // the keyboard over it.
    if (window.matchMedia('(pointer: coarse)').matches) return;
    window.requestAnimationFrame(() => searchRef.current?.focus());
  };

  const archive = async (conversation: AiConversation): Promise<void> => {
    await archiveConversation.mutateAsync({ conversationId: conversation.id, workspaceId });
    if (conversation.id !== activeConversationId) return;

    const remaining = rows.filter((entry) => entry.id !== conversation.id);
    onSelect(remaining[0]?.id ?? null);
  };

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={changeOpen}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              // `shrink`: a button keeps its width by default, and a long
              // title would push the header's other buttons off a phone's
              // screen (issue #354).
              className="min-w-0 shrink gap-1"
              data-testid="ai-conversation-switcher"
            >
              <span className="max-w-[14rem] truncate">
                {active === null ? t('newChat') : titleOf(active.title)}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="w-72">
          <div className="relative p-1">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchRef}
              type="search"
              value={query}
              placeholder={t('searchPlaceholder')}
              aria-label={t('searchLabel')}
              className="h-8 pl-7"
              data-testid="ai-conversation-search"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (!KEYS_FOR_THE_MENU.has(event.key)) event.stopPropagation();
              }}
            />
          </div>
          <DropdownMenuItem
            data-testid="ai-new-conversation"
            onClick={() => {
              setMenuOpen(false);
              onCreateNew();
            }}
          >
            <PlusIcon /> {t('newChat')}
          </DropdownMenuItem>
          <DropdownMenuItem
            data-testid="ai-all-conversations"
            render={<Link href="/chats" />}
            onClick={() => setMenuOpen(false)}
          >
            <ListIcon /> {t('allChats')}
          </DropdownMenuItem>
          {rows.length > 0 || searching ? <DropdownMenuSeparator /> : null}
          {searching && rows.length === 0 && !conversations.isFetching ? (
            <p
              role="status"
              className="px-2 py-1.5 text-sm text-muted-foreground"
              data-testid="ai-conversation-search-empty"
            >
              {t('searchEmpty')}
            </p>
          ) : null}
          {rows.map((conversation) => {
            const current = conversation.id === activeConversationId;
            return (
              <div key={conversation.id} className="flex items-center gap-0.5">
                <DropdownMenuItem
                  className={cn(
                    'min-w-0 flex-1',
                    current &&
                      'bg-accent-strong font-medium text-foreground data-highlighted:bg-accent-strong data-highlighted:text-foreground',
                  )}
                  aria-current={current ? 'true' : undefined}
                  data-testid="ai-conversation-option"
                  onClick={() => {
                    setMenuOpen(false);
                    onSelect(conversation.id);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{titleOf(conversation.title)}</span>
                  <span
                    className={cn(
                      'shrink-0 text-xs',
                      current ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {formatRelativeTime(conversation.lastMessageAt)}
                  </span>
                  {current ? <CheckIcon aria-hidden /> : null}
                </DropdownMenuItem>
                <button
                  type="button"
                  aria-label={t('rename')}
                  className="shrink-0 rounded-sm p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  onClick={(event) => {
                    event.stopPropagation();
                    setRenaming(conversation);
                  }}
                >
                  <PencilIcon className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={t('archive')}
                  className="shrink-0 rounded-sm p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  onClick={(event) => {
                    event.stopPropagation();
                    void archive(conversation);
                  }}
                >
                  <ArchiveIcon className="size-3.5" />
                </button>
              </div>
            );
          })}
          {conversations.hasNextPage ? (
            <DropdownMenuItem
              closeOnClick={false}
              disabled={conversations.isFetchingNextPage}
              className="justify-center text-muted-foreground"
              data-testid="ai-conversation-more"
              onClick={() => void conversations.fetchNextPage()}
            >
              {conversations.isFetchingNextPage ? t('loadingMore') : t('showMore')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConversationRenameDialog conversation={renaming} onClose={() => setRenaming(null)} />
    </>
  );
}
