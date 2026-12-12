'use client';

import { type UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AttentionItem,
  type ChangesetDetail,
  type ChangesetResponse,
} from '@exocortex/contracts';
import { Button, ErrorState, LoadingState, Textarea } from '@exocortex/ui';

import { useChangeset, useDecideChangeset } from '@/lib/api/changeset-queries';

import { ChangesetChangeCard } from '../changesets/changeset-change';

/**
 * Deciding a proposal where it is asked for (issue #398).
 *
 * An approval about a changeset is that changeset's decision, so the card
 * offers the decision itself: take it, turn it down, or look at it first.
 * Both verbs go to the changeset's own routes, as the person, at the revision
 * each change was proposed on; deciding the last change settles the approval
 * on the server in the same request and carries on a run that waits on it.
 * There is no answer without a decision, because one settled the question and
 * left the proposal lying open (the report that started this issue).
 *
 * Looking opens the changes inside the card, divided by rules rather than
 * framed again, with a checkbox on each that still fits its page. Leaving
 * every box ticked keeps the two buttons about everything; unticking one
 * turns them into "take these" and "turn these down", and the rest stays
 * open on the card. A change whose page moved is said before anybody clicks:
 * taking it does not write it, the server records it as stale and the agent
 * hears that it has to propose again.
 */

type Changeset = NonNullable<AttentionItem['changeset']>;

/** Whether this card is where the approval is decided: open, intact, with something left to decide. */
export function decidesChangeset(item: AttentionItem): boolean {
  const changeset = item.changeset;
  return item.status === 'open' && changeset !== null && changeset.intact && !changeset.closed;
}

/** How far the proposal is decided, in one line. */
export function ChangesetProgress({ changeset }: { changeset: Changeset }) {
  const t = useTranslations('attention.changeset');
  const decided = changeset.applied + changeset.rejected + changeset.stale;
  const parts =
    decided === 0
      ? [t('waiting', { count: changeset.pending })]
      : [
          t('applied', { applied: changeset.applied, total: changeset.total }),
          changeset.rejected > 0 ? t('rejected', { count: changeset.rejected }) : null,
          changeset.stale > 0 ? t('stale', { count: changeset.stale }) : null,
          changeset.pending > 0 ? t('pending', { count: changeset.pending }) : null,
        ].filter((part) => part !== null);
  return (
    // Polite: a partial decision changes this line while the card stays (issue #398).
    <p
      className="text-muted-foreground"
      aria-live="polite"
      data-testid="attention-changeset-progress"
    >
      {parts.join(' · ')}
    </p>
  );
}

/** The ids a person can still choose: pending, and still fitting their page. */
function choosableOf(detail: ChangesetDetail | undefined): readonly string[] {
  if (detail === undefined) return [];
  return detail.changes
    .filter((change) => change.status === 'pending' && change.applicable)
    .map((change) => change.id);
}

export function AttentionChangesetDecision({
  item,
  changeset,
  links,
}: {
  item: AttentionItem;
  changeset: Changeset;
  /** Where else this leads (the chat, the work item), at the end of the button row. */
  links: React.ReactNode;
}) {
  const t = useTranslations('attention.changeset');
  const tItem = useTranslations('attention.item');
  const decide = useDecideChangeset(item.workspaceId, changeset.id);
  const [viewing, setViewing] = React.useState(false);
  const detail = useChangeset(changeset.id, { enabled: viewing });
  const [noteOpen, setNoteOpen] = React.useState(false);
  const [note, setNote] = React.useState('');
  // Null while nobody touched a box: then the buttons are about everything.
  const [picked, setPicked] = React.useState<ReadonlySet<string> | null>(null);

  const choosable = choosableOf(detail.data?.changeset);
  const selection = picked === null ? null : choosable.filter((id) => picked.has(id));
  const partial = viewing && selection !== null && selection.length !== choosable.length;
  const chosen = selection?.length ?? 0;
  const allOutdated = changeset.outdated > 0 && changeset.outdated === changeset.pending;
  const regionId = `attention-${item.id}-changes`;
  const idle = decide.isPending || (partial && chosen === 0);

  const run = (verb: 'apply' | 'reject') => {
    const trimmed = note.trim();
    decide.mutate(
      {
        verb,
        request: {
          ...(partial && selection !== null ? { changeIds: selection } : {}),
          ...(trimmed.length === 0 ? {} : { note: trimmed }),
        },
      },
      {
        onSuccess: () => {
          setPicked(null);
          setNote('');
        },
      },
    );
  };

  const applyLabel = partial
    ? t('applySelected', { count: chosen })
    : t(allOutdated ? 'returnStale' : 'apply');

  return (
    <>
      <OutdatedNotice item={item} changeset={changeset} />
      {noteOpen ? (
        <NoteField id={`attention-${item.id}-note`} note={note} onChange={setNote} />
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={idle}
          onClick={() => run('apply')}
          data-testid="attention-changeset-apply"
        >
          {applyLabel}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={idle}
          onClick={() => run('reject')}
          data-testid="attention-changeset-reject"
        >
          {partial ? t('rejectSelected', { count: chosen }) : t('reject')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={viewing}
          aria-controls={viewing ? regionId : undefined}
          onClick={() => setViewing((open) => !open)}
          data-testid="attention-changeset-view"
        >
          {viewing ? t('hide') : t('view')}
        </Button>
        {noteOpen ? null : (
          <Button size="sm" variant="ghost" onClick={() => setNoteOpen(true)}>
            {tItem('addNote')}
          </Button>
        )}
        {links}
      </div>
      {decide.isError ? (
        <p role="alert" className="mt-2 text-sm text-destructive-text">
          {decide.error.message || tItem('failed')}
        </p>
      ) : null}

      {viewing ? (
        <ChangesRegion
          id={regionId}
          workspaceId={item.workspaceId}
          detail={detail}
          choosable={choosable}
          selection={selection}
          onToggle={(id, next) =>
            setPicked((current) => {
              const copy = new Set(current ?? choosable);
              if (next) copy.add(id);
              else copy.delete(id);
              return copy;
            })
          }
        />
      ) : null}
    </>
  );
}

/**
 * Said before anybody clicks: a change whose page moved is not written by
 * taking it, it goes back as stale. When a run waits on the decision, the
 * agent proposes again on the page as it is now; otherwise somebody has to
 * ask it to.
 */
function OutdatedNotice({ item, changeset }: { item: AttentionItem; changeset: Changeset }) {
  const t = useTranslations('attention.changeset');
  if (changeset.outdated === 0) return null;
  const allOutdated = changeset.outdated === changeset.pending;
  // A run carries on after the decision when it waits on it: the review of a
  // work item sends the work back, a paused chat gets the decision posted.
  const carriesOn = item.workItem !== null || item.blocking;
  return (
    <p
      role="status"
      className="mt-2 max-w-measure text-sm text-destructive-text"
      data-testid="attention-changeset-outdated"
    >
      {allOutdated
        ? t(carriesOn ? 'outdatedAllCarriesOn' : 'outdatedAll')
        : t('outdatedSome', { count: changeset.outdated })}
    </p>
  );
}

function NoteField({
  id,
  note,
  onChange,
}: {
  id: string;
  note: string;
  onChange: (next: string) => void;
}) {
  const t = useTranslations('attention.changeset');
  return (
    <div className="mt-3 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {t('noteLabel')}
      </label>
      <Textarea
        id={id}
        rows={2}
        value={note}
        placeholder={t('notePlaceholder')}
        onChange={(event) => onChange(event.target.value)}
        data-testid="attention-note"
      />
    </div>
  );
}

/** The changes with their diffs, a box on each that can still be chosen when there is a choice. */
function ChangesRegion({
  id,
  workspaceId,
  detail,
  choosable,
  selection,
  onToggle,
}: {
  id: string;
  workspaceId: string;
  detail: UseQueryResult<ChangesetResponse>;
  choosable: readonly string[];
  selection: readonly string[] | null;
  onToggle: (id: string, next: boolean) => void;
}) {
  const t = useTranslations('attention.changeset');
  const choice = choosable.length > 1;
  return (
    <section
      id={id}
      aria-label={t('changesLabel')}
      className="mt-3 flex flex-col gap-3"
      data-testid="attention-changeset-changes"
    >
      {detail.isPending ? (
        <LoadingState variant="skeleton" rows={3} label={t('loading')} />
      ) : detail.isError ? (
        <ErrorState title={t('loadFailed')} onRetry={() => void detail.refetch()} />
      ) : (
        <ChangeList
          workspaceId={workspaceId}
          changeset={detail.data.changeset}
          choice={choice}
          choosable={choosable}
          selection={selection}
          onToggle={onToggle}
        />
      )}
    </section>
  );
}

function ChangeList({
  workspaceId,
  changeset,
  choice,
  choosable,
  selection,
  onToggle,
}: {
  workspaceId: string;
  changeset: ChangesetDetail;
  choice: boolean;
  choosable: readonly string[];
  selection: readonly string[] | null;
  onToggle: (id: string, next: boolean) => void;
}) {
  const t = useTranslations('attention.changeset');
  return (
    <>
      {choice ? (
        <p className="max-w-measure text-xs text-muted-foreground">{t('pickHint')}</p>
      ) : null}
      {changeset.changes.map((change) => (
        <ChangesetChangeCard
          key={change.id}
          workspaceId={workspaceId}
          change={change}
          framed={false}
          selectable={choice && choosable.includes(change.id)}
          selected={selection === null || selection.includes(change.id)}
          onToggle={(next) => onToggle(change.id, next)}
        />
      ))}
      <Link
        href={`/arbeitsbereich/${workspaceId}/vorschlaege/${changeset.id}`}
        className="w-fit text-sm text-muted-foreground hover:text-foreground hover:underline"
      >
        {t('openProposal')}
      </Link>
    </>
  );
}
