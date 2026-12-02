'use client';

import { Extension } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { type Editor } from '@tiptap/react';
import Suggestion, { type SuggestionKeyDownProps } from '@tiptap/suggestion';
import { AtSignIcon, CalendarIcon, FileTextIcon } from 'lucide-react';
import { useTimeZone, useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentSummary } from '@exocortex/contracts';
import { type MentionKind } from '@exocortex/editor';
import { cn } from '@exocortex/ui';

import { useSearch } from '@/lib/api/search-queries';
import { toWallClock } from '@/lib/wall-clock';

import {
  SuggestionKeyboard,
  SuggestionPopup,
  useActiveOptionInView,
  useSuggestionAnchor,
  useSuggestionHighlight,
  useSuggestionSnapshot,
} from './suggestion-menu';

/** One offered mention. */
export interface MentionCandidate {
  kind: MentionKind;
  label: string;
  /** Short qualifier shown on the right, so the kinds stay distinguishable. */
  hint: string;
}

const MentionPluginKey = new PluginKey('exocortexMentionMenu');

const KIND_ICONS: Readonly<Record<MentionKind, React.ComponentType<{ className?: string }>>> = {
  page: FileTextIcon,
  user: AtSignIcon,
  date: CalendarIcon,
};

/** Creates the keyboard bridge. Call once, next to `useEditor`. */
export function createMentionKeyboard(): SuggestionKeyboard {
  return new SuggestionKeyboard();
}

/** The ProseMirror side of the `@` menu; see `slash-menu.tsx` for the split. */
export function createMentionExtension(keyboard: SuggestionKeyboard): Extension {
  return Extension.create({
    name: 'exocortexMentionMenu',

    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          pluginKey: MentionPluginKey,
          char: '@',
          // A person's name contains spaces, so the query must be allowed to.
          allowSpaces: true,
          allow: ({ editor }) => editor.isEditable && !editor.isActive('codeBlock'),
          render: () => ({
            onKeyDown: ({ event }: SuggestionKeyDownProps) => keyboard.handleKeyDown(event),
          }),
        }),
      ];
    },
  });
}

/** ISO date, which is what the `@(…)` mention notation stores. */
function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

/** The words next to the date shortcuts, in the reader's language. */
interface DateHints {
  today: string;
  tomorrow: string;
  yesterday: string;
  typed: string;
}

/**
 * Date shortcuts offered while typing `@`.
 *
 * Relative labels are resolved to an absolute date at insertion time: „heute" in a
 * document read next month would otherwise mean the wrong day. The hint is also
 * what a typed word is matched against, so a reader finds today by their own word.
 */
function dateCandidates(
  query: string,
  hints: DateHints,
  timeZone: string | undefined,
): MentionCandidate[] {
  // Today in the zone the reader reads times in (issue #328), not the device's.
  const now = toWallClock(new Date(), timeZone);
  const shift = (days: number): Date => new Date(now.getTime() + days * 86_400_000);

  const options: MentionCandidate[] = [
    { kind: 'date', label: isoDate(now), hint: hints.today },
    { kind: 'date', label: isoDate(shift(1)), hint: hints.tomorrow },
    { kind: 'date', label: isoDate(shift(-1)), hint: hints.yesterday },
  ];

  // A typed ISO date is offered verbatim, so any day is reachable.
  if (/^\d{4}-\d{2}-\d{2}$/.test(query)) {
    options.unshift({ kind: 'date', label: query, hint: hints.typed });
  }

  if (query.length === 0) return options;
  return options.filter(
    (option) => option.label.startsWith(query) || option.hint.toLowerCase().startsWith(query),
  );
}

/** How many pages the menu offers at once. */
const MAX_PAGE_CANDIDATES = 6;

/**
 * The `@` menu: pages, people and dates.
 *
 * Pages and people come from data the shell already loaded, so typing `@` costs no
 * request. The sidebar's tree names no database rows (issue #221), so once two
 * letters are typed and the tree has not filled the list, the search is asked
 * as well and its hits whose title contains the words join below.
 */
export function MentionMenu({
  editor,
  keyboard,
  workspaceId,
  pages,
  users,
}: {
  editor: Editor;
  keyboard: SuggestionKeyboard;
  workspaceId: string;
  pages: readonly Pick<DocumentSummary, 'title'>[];
  users: readonly { id: string; name: string }[];
}) {
  const t = useTranslations('editor.mentionMenu');
  const timeZone = useTimeZone();
  const snapshot = useSuggestionSnapshot(editor, MentionPluginKey);
  const anchor = useSuggestionAnchor(editor, snapshot);
  const { index, setIndex } = useSuggestionHighlight(snapshot?.query ?? null);
  const listRef = React.useRef<HTMLDivElement>(null);

  const needle = snapshot === null ? '' : snapshot.query.trim().toLowerCase();
  const localPages = React.useMemo(
    () =>
      pages
        .filter((page) => needle.length === 0 || page.title.toLowerCase().includes(needle))
        .slice(0, MAX_PAGE_CANDIDATES)
        .map((page) => page.title),
    [needle, pages],
  );
  const search = useSearch(
    workspaceId,
    snapshot !== null && localPages.length < MAX_PAGE_CANDIDATES ? needle : '',
  );
  const pageTitles = React.useMemo(() => {
    const titles = [...localPages];
    for (const hit of search.data?.results ?? []) {
      if (titles.length >= MAX_PAGE_CANDIDATES) break;
      if (!hit.title.toLowerCase().includes(needle) || titles.includes(hit.title)) continue;
      titles.push(hit.title);
    }
    return titles;
  }, [localPages, needle, search.data]);

  const items = React.useMemo((): MentionCandidate[] => {
    if (snapshot === null) return [];
    const matches = (value: string): boolean =>
      needle.length === 0 || value.toLowerCase().includes(needle);

    return [
      ...pageTitles.map<MentionCandidate>((title) => ({
        kind: 'page',
        label: title,
        hint: t('page'),
      })),
      ...users
        .filter((user) => matches(user.name))
        .slice(0, 4)
        .map<MentionCandidate>((user) => ({ kind: 'user', label: user.name, hint: t('person') })),
      ...dateCandidates(
        needle,
        {
          today: t('today'),
          tomorrow: t('tomorrow'),
          yesterday: t('yesterday'),
          typed: t('typedDate'),
        },
        timeZone,
      ),
    ];
  }, [needle, pageTitles, snapshot, t, users, timeZone]);

  const choose = React.useCallback(
    (chosen: number): void => {
      const candidate = items[chosen];
      if (candidate === undefined || snapshot === null) return;
      editor
        .chain()
        .focus()
        .deleteRange({ from: snapshot.from, to: snapshot.to })
        .insertMention({ kind: candidate.kind, label: candidate.label })
        .run();
    },
    [editor, items, snapshot],
  );

  useActiveOptionInView(listRef, items.length === 0 ? '' : `mention-option-${index}`);

  React.useEffect(() => {
    keyboard.publish({ count: items.length, index, setIndex, choose });
    return () => keyboard.publish(null);
  }, [choose, index, items.length, keyboard, setIndex]);

  if (snapshot === null || anchor === null) return null;

  return (
    <SuggestionPopup anchor={anchor}>
      {items.length === 0 ? (
        <div
          className="w-64 rounded-md border border-border bg-popover p-3 text-sm text-muted-foreground shadow-md"
          data-testid="mention-menu-empty"
        >
          {t('empty', { query: snapshot.query })}
        </div>
      ) : (
        <div
          ref={listRef}
          role="listbox"
          aria-label={t('label')}
          aria-activedescendant={`mention-option-${index}`}
          data-testid="mention-menu"
          className="max-h-[min(18rem,var(--available-height,18rem))] w-64 overflow-y-auto overscroll-contain rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {items.map((candidate, position) => {
            const Icon = KIND_ICONS[candidate.kind];
            return (
              <div
                key={`${candidate.kind}-${candidate.label}`}
                id={`mention-option-${position}`}
                role="option"
                aria-selected={position === index}
                data-testid={`mention-option-${candidate.kind}`}
                className={cn(
                  'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm',
                  position === index && 'bg-accent-strong text-foreground',
                )}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(position);
                }}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{candidate.label}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{candidate.hint}</span>
              </div>
            );
          })}
        </div>
      )}
    </SuggestionPopup>
  );
}
