'use client';

import { ShieldCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  FOREIGN_CONTENT_KINDS,
  FOREIGN_CONTENT_STATES,
  type ForeignContentEntry,
  type ForeignContentState,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  Input,
  Label,
  LoadingState,
  Toggle,
  ToggleGroup,
} from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import {
  useForeignContent,
  useMarkForeignContent,
  useRevokeForeignMark,
} from '@/lib/api/foreign-content-queries';
import { documentHref } from '@/lib/document-href';
import { useFormatter } from '@/lib/formatter';

const KIND_FILTERS = ['all', ...FOREIGN_CONTENT_KINDS] as const;
type KindFilter = (typeof KIND_FILTERS)[number];

/**
 * "Fremdinhalte" in the settings dialog (issue #430, ADR-096 addendum): what
 * counts as foreign for one's own AI runs, why, and one button per entry to
 * say "this one is safe". A mark is the person's and covers exactly the
 * content as it is now; once the content changes the entry says so and
 * counts as foreign again. There is deliberately no "select all" and no
 * button for a whole calendar or folder.
 *
 * In the account's settings rather than the workspace overview: a mark
 * counts for the person who set it and nobody else, and the list spans every
 * workspace the person belongs to.
 */
export function ForeignContentSettings() {
  const t = useTranslations('account.foreignContent');
  const [kind, setKind] = React.useState<KindFilter>('all');
  const [state, setState] = React.useState<ForeignContentState>('all');
  const [search, setSearch] = React.useState('');
  const [q, setQ] = React.useState('');

  // The search asks the server once the person stops typing for a moment.
  React.useEffect(() => {
    const timer = setTimeout(() => setQ(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useForeignContent({ kind: kind === 'all' ? null : kind, state, q });
  const mark = useMarkForeignContent();
  const revoke = useRevokeForeignMark();
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? [];
  const error = mark.error ?? revoke.error;
  const failure =
    error === null ? null : messageForCode(error instanceof ApiError ? error.code : undefined);

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-labelledby="foreign-content-heading">
        <h2 id="foreign-content-heading" className="text-sm font-semibold">
          {t('title')}
        </h2>
        <p className="max-w-measure text-sm text-muted-foreground">{t('explain')}</p>
        <p className="max-w-measure text-sm text-muted-foreground">{t('scope')}</p>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="foreign-content-list-heading">
        <h2 id="foreign-content-list-heading" className="text-sm font-semibold">
          {t('listTitle')}
        </h2>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="foreign-content-search">{t('searchLabel')}</Label>
          <Input
            id="foreign-content-search"
            type="search"
            value={search}
            maxLength={200}
            placeholder={t('searchPlaceholder')}
            onChange={(event) => setSearch(event.target.value)}
            data-testid="foreign-content-search"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ToggleGroup
            aria-label={t('kindFilter')}
            value={[kind]}
            onValueChange={(next) => {
              const chosen = next.at(-1) as KindFilter | undefined;
              if (chosen !== undefined) setKind(chosen);
            }}
            data-testid="foreign-content-kind"
          >
            {KIND_FILTERS.map((value) => (
              <Toggle key={value} value={value} variant="outline" size="sm">
                {t(`kinds.${value}`)}
              </Toggle>
            ))}
          </ToggleGroup>
          <ToggleGroup
            aria-label={t('stateFilter')}
            value={[state]}
            onValueChange={(next) => {
              const chosen = next.at(-1) as ForeignContentState | undefined;
              if (chosen !== undefined) setState(chosen);
            }}
            data-testid="foreign-content-state"
          >
            {FOREIGN_CONTENT_STATES.map((value) => (
              <Toggle key={value} value={value} variant="outline" size="sm">
                {t(`states.${value}`)}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>

        {failure === null ? null : (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}

        {query.isPending ? (
          <LoadingState label={t('loading')} variant="skeleton" rows={3} />
        ) : query.isError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {messageForCode(query.error instanceof ApiError ? query.error.code : undefined)}
            </AlertDescription>
          </Alert>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={ShieldCheckIcon}
            title={t('emptyTitle')}
            description={t('emptyDescription')}
            className="rounded-lg border border-dashed border-border"
          />
        ) : (
          <ul className="flex flex-col gap-2" aria-live="polite">
            {entries.map((entry) => (
              <ForeignContentRow
                key={`${entry.kind}:${entry.subjectId}:${entry.propertyId ?? ''}`}
                entry={entry}
                busy={mark.isPending || revoke.isPending}
                onMark={() => mark.mutate(entry)}
                onRevoke={(markId) => revoke.mutate(markId)}
              />
            ))}
          </ul>
        )}

        {query.hasNextPage ? (
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
              data-testid="foreign-content-more"
            >
              {t('more')}
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

const DATE_TIME = {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
} as const;

function ForeignContentRow({
  entry,
  busy,
  onMark,
  onRevoke,
}: {
  entry: ForeignContentEntry;
  busy: boolean;
  onMark: () => void;
  onRevoke: (markId: string) => void;
}) {
  const t = useTranslations('account.foreignContent');
  const format = useFormatter();
  const safe = entry.mark?.valid === true;
  const place = entry.place.title === '' ? t('untitled') : entry.place.title;
  const where =
    entry.column === null ? place : t('placeWithColumn', { place, column: entry.column });

  return (
    <li
      className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border p-3"
      data-testid="foreign-content-entry"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="muted">{t(`kinds.${entry.kind}`)}</Badge>
          <span className="min-w-0 font-medium break-words">
            {entry.label === '' ? t('untitled') : entry.label}
          </span>
          {safe ? (
            <Badge variant="secondary" data-testid="foreign-content-safe">
              {t('markedSafe')}
            </Badge>
          ) : null}
        </div>
        <span className="text-xs text-muted-foreground">
          {t('where', { workspace: entry.workspace.name })}{' '}
          {entry.place.documentId === null ? (
            where
          ) : (
            <Link
              className="underline underline-offset-2"
              href={documentHref(entry.workspace.id, entry.place.documentId, 'PAGE')}
            >
              {where}
            </Link>
          )}
        </span>
        <span className="text-xs text-muted-foreground">
          {t(`reasons.${entry.reason}`)}
          {entry.kind === 'file' ? ` ${t(`screening.${entry.screening ?? 'none'}`)}` : ''}
        </span>
        {entry.mark === null ? null : (
          <span className="text-xs text-muted-foreground" data-testid="foreign-content-mark">
            {entry.mark.valid
              ? t('markedAt', { date: format.dateTime(new Date(entry.mark.markedAt), DATE_TIME) })
              : t('markLapsed')}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {safe ? null : (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onMark}
            data-testid="foreign-content-mark-safe"
          >
            <ShieldCheckIcon className="size-4" /> {t('markSafe')}
          </Button>
        )}
        {entry.mark === null ? null : (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onRevoke(entry.mark?.id ?? '')}
            data-testid="foreign-content-revoke"
          >
            {t('revoke')}
          </Button>
        )}
      </div>
    </li>
  );
}
