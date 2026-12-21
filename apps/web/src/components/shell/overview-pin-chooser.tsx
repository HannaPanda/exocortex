'use client';

import { DatabaseIcon, FileTextIcon, Heading1Icon, LayoutListIcon, SearchIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type OverviewDocument,
  type OverviewPinTarget,
  type WorkspaceOverviewResponse,
} from '@exocortex/contracts';
import { type CommandItem, CommandPalette } from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { useDatabaseViews } from '@/lib/api/database-queries';
import { usePinToOverview } from '@/lib/api/overview-pin-queries';
import { useSavedQueries } from '@/lib/api/saved-query-queries';
import { useSearch } from '@/lib/api/search-queries';
import { useDocumentFragment } from '@/lib/api/transclusion-queries';

type Step =
  | { kind: 'root' }
  | { kind: 'databases' }
  | { kind: 'views'; databaseId: string; title: string }
  | { kind: 'queries' }
  | { kind: 'pages' }
  | { kind: 'sections'; documentId: string; title: string };

const ICON = 'size-4 text-muted-foreground';

function matches(label: string, query: string): boolean {
  const wanted = query.trim().toLocaleLowerCase();
  return wanted === '' || label.toLocaleLowerCase().includes(wanted);
}

/**
 * Choosing what a new box on the start page shows (issue #432): a view of a
 * database, a saved search, or a page or one of its sections. One palette
 * that asks a second question where there is one (which view, which
 * section), the way the command palette's menus do; Backspace in the empty
 * field goes back a step.
 */
export function OverviewPinChooser({
  workspaceId,
  open,
  onOpenChange,
  databases,
  recentPages,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  databases: readonly WorkspaceOverviewResponse['databases'][number][];
  recentPages: readonly OverviewDocument[];
}) {
  const t = useTranslations('shell.overviewPins.chooser');
  const [steps, setSteps] = React.useState<Step[]>([{ kind: 'root' }]);
  const [query, setQuery] = React.useState('');
  const [failed, setFailed] = React.useState(false);
  const step = steps[steps.length - 1] ?? { kind: 'root' };
  const pin = usePinToOverview(workspaceId);

  const enter = (next: Step) => {
    setSteps((current) => [...current, next]);
    setQuery('');
  };
  const back = (depth?: number) => {
    setSteps((current) =>
      depth === undefined
        ? current.slice(0, Math.max(1, current.length - 1))
        : current.slice(0, depth + 1),
    );
    setQuery('');
  };
  const reset = () => {
    setSteps([{ kind: 'root' }]);
    setQuery('');
    setFailed(false);
  };
  const choose = (target: OverviewPinTarget) => {
    setFailed(false);
    pin.mutate(
      { target },
      {
        onSuccess: () => onOpenChange(false),
        onError: () => setFailed(true),
      },
    );
  };

  const views = useDatabaseViews(open && step.kind === 'views' ? step.databaseId : undefined);
  const queries = useSavedQueries(open && step.kind === 'queries' ? workspaceId : undefined);
  const search = useSearch(open && step.kind === 'pages' ? workspaceId : undefined, query);
  const outline = useDocumentFragment(
    open && step.kind === 'sections' ? step.documentId : null,
    null,
    { outline: true },
  );

  const items = ((): CommandItem[] => {
    switch (step.kind) {
      case 'root':
        return [
          {
            id: 'kind-view',
            group: t('kinds'),
            label: t('databaseView'),
            icon: <DatabaseIcon className={ICON} />,
            submenu: true,
            onSelect: () => enter({ kind: 'databases' }),
          },
          {
            id: 'kind-query',
            group: t('kinds'),
            label: t('savedQuery'),
            icon: <SearchIcon className={ICON} />,
            submenu: true,
            onSelect: () => enter({ kind: 'queries' }),
          },
          {
            id: 'kind-page',
            group: t('kinds'),
            label: t('page'),
            icon: <FileTextIcon className={ICON} />,
            submenu: true,
            onSelect: () => enter({ kind: 'pages' }),
          },
        ].filter((item) => matches(item.label, query));
      case 'databases':
        return databases
          .filter((database) => matches(database.title, query))
          .map((database) => ({
            id: `database-${database.id}`,
            group: t('databases'),
            label: database.title.trim() === '' ? t('untitled') : database.title,
            icon: (
              <DocumentIcon
                icon={database.icon}
                iconColor={database.iconColor}
                type={database.type}
                className={ICON}
              />
            ),
            submenu: true,
            onSelect: () =>
              enter({ kind: 'views', databaseId: database.id, title: database.title }),
          }));
      case 'views':
        return (views.data ?? [])
          .filter((view) => matches(view.name, query))
          .map((view) => ({
            id: `view-${view.id}`,
            group: t('views'),
            label: view.name,
            icon: <LayoutListIcon className={ICON} />,
            onSelect: () =>
              choose({ kind: 'database_view', databaseId: step.databaseId, viewId: view.id }),
          }));
      case 'queries':
        return (queries.data?.savedQueries ?? [])
          .filter((saved) => matches(saved.name, query))
          .map((saved) => ({
            id: `query-${saved.id}`,
            group: t('savedQueries'),
            label: saved.name,
            icon: <SearchIcon className={ICON} />,
            onSelect: () => choose({ kind: 'saved_query', savedQueryId: saved.id }),
          }));
      case 'pages': {
        const found =
          query.trim().length > 1
            ? (search.data?.results ?? [])
                .filter((result) => result.type === 'PAGE')
                .map((result) => ({ id: result.documentId, title: result.title }))
            : recentPages
                .filter((page) => page.type === 'PAGE')
                .map((page) => ({ id: page.id, title: page.title }));
        return found.map((page) => ({
          id: `page-${page.id}`,
          group: query.trim().length > 1 ? t('found') : t('recent'),
          label: page.title.trim() === '' ? t('untitled') : page.title,
          icon: <FileTextIcon className={ICON} />,
          submenu: true,
          onSelect: () => enter({ kind: 'sections', documentId: page.id, title: page.title }),
        }));
      }
      case 'sections': {
        const headings = (outline.data?.blocks ?? []).filter((block) => block.level !== null);
        return [
          {
            id: 'whole-page',
            group: t('sections'),
            label: t('wholePage'),
            icon: <FileTextIcon className={ICON} />,
            onSelect: () => choose({ kind: 'page', documentId: step.documentId, blockId: null }),
          },
          ...headings.map((block) => ({
            id: `section-${block.blockId}`,
            group: t('sections'),
            label: block.preview.trim() === '' ? t('untitled') : block.preview,
            icon: <Heading1Icon className={ICON} />,
            onSelect: () =>
              choose({ kind: 'page', documentId: step.documentId, blockId: block.blockId }),
          })),
        ].filter((item) => matches(item.label, query));
      }
    }
  })();

  const trail = steps.slice(1).map((entry) => {
    switch (entry.kind) {
      case 'databases':
        return t('databaseView');
      case 'views':
        return entry.title.trim() === '' ? t('untitled') : entry.title;
      case 'queries':
        return t('savedQuery');
      case 'pages':
        return t('page');
      case 'sections':
        return entry.title.trim() === '' ? t('untitled') : entry.title;
      default:
        return '';
    }
  });

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      onClosed={reset}
      query={query}
      onQueryChange={setQuery}
      items={items}
      trail={trail}
      onBack={back}
      placeholder={step.kind === 'pages' ? t('searchPages') : t('placeholder')}
      emptyLabel={t('empty')}
      footer={
        failed ? (
          <p className="px-3 py-2 text-xs text-destructive-text" role="alert">
            {t('failed')}
          </p>
        ) : undefined
      }
    />
  );
}
