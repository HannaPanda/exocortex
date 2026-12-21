'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AttentionItem,
  type AttentionOption,
  CATALOGUED_ATTENTION_OPTIONS,
  type CataloguedAttentionOption,
  type WorkItemParticipant,
} from '@exocortex/contracts';
import { Badge, Button, Textarea } from '@exocortex/ui';

import { useResolveAttention } from '@/lib/api/attention-queries';
import { useFormatter } from '@/lib/formatter';

import { AttentionChangesetDecision, decidesChangeset } from './attention-changeset';
import { AttentionCheckpoint } from './attention-checkpoint';

/**
 * One thing that waits on the reader (issue #139).
 *
 * The card answers three questions in reading order: what kind of thing this
 * is and what it is about (the badge and the title), why it needs you (the
 * reason), and what you can do about it right here (the options). Everything
 * about where it came from is one quiet line, because it helps somebody decide
 * without being what they decide on.
 *
 * An answer in words is either asked for, and then the field is simply there,
 * or optional, and then it hides behind "Notiz dazu": a text field under
 * every review would make a two-second decision look like a form.
 *
 * An approval of a changeset is decided as that changeset (issue #398): the
 * card offers take, turn down and look, never an answer alone.
 */

/** Options whose words the reader's catalogue has: the system's and a workflow approval's. */
const CATALOGUED_OPTIONS: ReadonlySet<string> = new Set(CATALOGUED_ATTENTION_OPTIONS);

/** The option the card leads with: the one that moves the work forward. */
const PRIMARY: ReadonlySet<string> = new Set<CataloguedAttentionOption>([
  'accept',
  'answer',
  'unblock',
  'retry',
  'approve',
  'execute',
]);

/**
 * The free answer beside the offered options (issue #275): an agent's
 * question takes words instead of a choice; a system item's options are
 * effects, so one of them is always chosen.
 */
function takesWordsInstead(item: AttentionItem, noteOpen: boolean, note: string): boolean {
  return !item.system && item.options.length > 0 && noteOpen && note.trim().length > 0;
}

function kindVariant(item: AttentionItem): 'destructive' | 'outline' | 'default' {
  if (item.kind === 'run_failed' || item.kind === 'conflict') return 'destructive';
  if (item.kind === 'review') return 'default';
  return 'outline';
}

export function AttentionCard({
  item,
  showWorkspace = true,
}: {
  item: AttentionItem;
  /** Off where the card sits inside the work item it is about. */
  showWorkspace?: boolean;
}) {
  const t = useTranslations('attention');
  const resolve = useResolveAttention();
  const noteRequired = item.noteMode === 'required';
  const [noteOpen, setNoteOpen] = React.useState(noteRequired);
  const [note, setNote] = React.useState('');
  const open = item.status === 'open';

  const optionLabel = (option: AttentionOption): string =>
    option.label ??
    (CATALOGUED_OPTIONS.has(option.id)
      ? t(`option.${option.id as CataloguedAttentionOption}`)
      : option.id);

  const submit = (optionId: string | undefined) => {
    const trimmed = note.trim();
    resolve.mutate({
      attentionItemId: item.id,
      request: {
        ...(optionId === undefined ? {} : { optionId }),
        ...(trimmed.length === 0 ? {} : { note: trimmed }),
      },
    });
  };
  const missingNote = noteRequired && note.trim().length === 0;
  const answerInWords = takesWordsInstead(item, noteOpen, note);
  const workItemHref =
    item.workItem === null
      ? null
      : `/arbeitsbereich/${item.workspaceId}/auftraege/${item.workItem.id}`;

  return (
    <article
      className="rounded-lg border border-border bg-card p-4"
      data-testid="attention-item"
      data-kind={item.kind}
      aria-labelledby={`attention-${item.id}-title`}
    >
      <Origin item={item} showWorkspace={showWorkspace} />

      <h2 id={`attention-${item.id}-title`} className="mt-2 text-base font-medium text-pretty">
        {item.title}
      </h2>
      {item.reason === null ? null : (
        <p className="mt-1 max-w-measure text-sm whitespace-pre-wrap text-muted-foreground">
          {item.kind === 'run_failed' ? t('item.runError', { code: item.reason }) : item.reason}
        </p>
      )}
      <AttentionCheckpoint item={item} />

      {item.changeset !== null && decidesChangeset(item) ? (
        <AttentionChangesetDecision
          item={item}
          changeset={item.changeset}
          links={<ContextLinks item={item} workItemHref={workItemHref} />}
        />
      ) : open ? (
        <>
          {noteOpen ? (
            <div className="mt-3 flex flex-col gap-1">
              <label htmlFor={`attention-${item.id}-note`} className="text-xs font-medium">
                {t('item.noteLabel')}
              </label>
              <Textarea
                id={`attention-${item.id}-note`}
                rows={noteRequired ? 3 : 2}
                value={note}
                placeholder={t(
                  noteRequired ? 'item.notePlaceholderRequired' : 'item.notePlaceholderOptional',
                )}
                onChange={(event) => setNote(event.target.value)}
                data-testid="attention-note"
              />
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {item.options.length === 0 ? (
              <Button
                size="sm"
                disabled={missingNote || resolve.isPending}
                onClick={() => submit(undefined)}
                data-testid="attention-send"
              >
                {t('item.send')}
              </Button>
            ) : (
              item.options.map((option, index) => (
                <Button
                  key={option.id}
                  size="sm"
                  variant={
                    PRIMARY.has(option.id) || (!item.system && index === 0) ? 'default' : 'outline'
                  }
                  disabled={missingNote || resolve.isPending}
                  onClick={() => submit(option.id)}
                  data-testid={`attention-option-${option.id}`}
                >
                  {optionLabel(option)}
                </Button>
              ))
            )}
            {answerInWords ? (
              <Button
                size="sm"
                variant="outline"
                disabled={resolve.isPending}
                onClick={() => submit(undefined)}
                data-testid="attention-send-words"
              >
                {t('item.answerInWords')}
              </Button>
            ) : null}
            {!noteOpen && item.noteMode === 'optional' ? (
              <Button size="sm" variant="ghost" onClick={() => setNoteOpen(true)}>
                {t('item.addNote')}
              </Button>
            ) : null}
            <ContextLinks item={item} workItemHref={workItemHref} />
          </div>
          {resolve.isError ? (
            <p role="alert" className="mt-2 text-sm text-destructive-text">
              {resolve.error.message || t('item.failed')}
            </p>
          ) : null}
        </>
      ) : (
        <Settled item={item} optionLabel={optionLabel} workItemHref={workItemHref} />
      )}
    </article>
  );
}

/** What kind of thing this is, and where it came from: one quiet line above the title. */
function Origin({ item, showWorkspace }: { item: AttentionItem; showWorkspace: boolean }) {
  const t = useTranslations('attention');
  const format = useFormatter();
  const moment = (iso: string): string =>
    format.relativeTime(new Date(iso), { now: new Date(), style: 'long' });

  const raisedBy = (participant: WorkItemParticipant): string => {
    // A workflow's approval names the workflow; the person it runs as is who
    // switched it on, not who is asking (issue #163).
    if (item.workflow !== null) {
      return item.workflow.workflowName === null
        ? t('item.raisedByWorkflowGone')
        : t('item.raisedByWorkflow', { name: item.workflow.workflowName });
    }
    if (participant.kind === 'assistant') return t('item.raisedByAssistant');
    if (participant.name === null) return t('item.raisedBySomebody');
    return participant.kind === 'agent'
      ? t('item.raisedByAgent', { name: item.agentLabel ?? participant.name })
      : t('item.raisedBy', { name: participant.name });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={kindVariant(item)}>{t(`kind.${item.kind}`)}</Badge>
      {item.urgency === 'high' || item.urgency === 'urgent' ? (
        <span className="text-xs font-medium text-destructive-text">
          {t(`urgency.${item.urgency}`)}
        </span>
      ) : null}
      <span className="text-xs text-muted-foreground">
        {[
          raisedBy(item.raisedBy),
          showWorkspace ? t('item.workspace', { name: item.workspaceName }) : null,
          moment(item.createdAt),
        ]
          .filter((part) => part !== null)
          .join(' · ')}
      </span>
    </div>
  );
}

function ContextLinks({
  item,
  workItemHref,
}: {
  item: AttentionItem;
  workItemHref: string | null;
}) {
  const t = useTranslations('attention.item');
  return (
    <span className="ml-auto flex flex-wrap gap-3 text-sm">
      {item.run?.conversationId == null ? null : (
        <Link
          href={`/chats?fortsetzen=${item.run.conversationId}`}
          className="text-muted-foreground hover:text-foreground hover:underline"
        >
          {t('openConversation')}
        </Link>
      )}
      {workItemHref === null ? null : (
        <Link
          href={workItemHref}
          className="text-muted-foreground hover:text-foreground hover:underline"
          data-testid="attention-open-work-item"
        >
          {t('openWorkItem')}
        </Link>
      )}
    </span>
  );
}

/** The reasons an item went obsolete that the catalogue has words for. */
const OBSOLETE_REASONS = [
  'work_item_cancelled',
  'work_item_deleted',
  'withdrawn',
  'superseded',
  'subject_changed',
  'workflow_ended',
  'chat_moved_on',
  'approval_not_given',
  'expired',
  'conversation_deleted',
] as const;

function obsoleteReason(reason: string | undefined): (typeof OBSOLETE_REASONS)[number] | null {
  return OBSOLETE_REASONS.find((known) => known === reason) ?? null;
}

function Settled({
  item,
  optionLabel,
  workItemHref,
}: {
  item: AttentionItem;
  optionLabel: (option: AttentionOption) => string;
  workItemHref: string | null;
}) {
  const t = useTranslations('attention.item');
  const format = useFormatter();
  const moment =
    item.settledAt === null
      ? ''
      : format.relativeTime(new Date(item.settledAt), { now: new Date(), style: 'long' });
  const chosen = item.options.find((option) => option.id === item.resolution?.optionId);
  const knownReason = obsoleteReason(item.resolution?.reason);
  const resumeError = item.resolution?.resumeError;

  return (
    <div className="mt-3 flex flex-col gap-1 text-sm text-muted-foreground">
      <p>
        {item.status === 'obsolete'
          ? t('settledObsolete', { moment })
          : t('settledResolved', { name: item.settledBy?.name ?? t('settledBySystem'), moment })}
      </p>
      {chosen === undefined ? null : <p>{t('chose', { option: optionLabel(chosen) })}</p>}
      {knownReason === null ? null : <p>{t(`obsoleteReason.${knownReason}`)}</p>}
      {item.resolution?.callOutcome === undefined ? null : (
        <p
          className={
            item.resolution.callOutcome === 'executed' ? 'text-foreground' : 'text-destructive-text'
          }
          data-testid="attention-call-outcome"
        >
          {t(`callOutcome.${item.resolution.callOutcome}`, {
            code: item.resolution.callCode ?? '',
          })}
        </p>
      )}
      {/* A changeset's decision is said by its progress line; the note here is the agent's account. */}
      {item.resolution?.note === undefined || item.changeset !== null ? null : (
        <p className="whitespace-pre-wrap text-foreground">
          {t('quotedNote', { note: item.resolution.note })}
        </p>
      )}
      {item.resolution?.resumedRunId === undefined ? null : <p>{t('resumed')}</p>}
      {resumeError === undefined ? null : (
        <p className="text-destructive-text">{t('resumeFailed', { code: resumeError })}</p>
      )}
      {workItemHref === null ? null : (
        <Link href={workItemHref} className="w-fit hover:text-foreground hover:underline">
          {t('openWorkItem')}
        </Link>
      )}
    </div>
  );
}
