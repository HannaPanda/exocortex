'use client';

import { type UseQueryResult } from '@tanstack/react-query';
import { BookmarkPlusIcon, SaveIcon, Trash2Icon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  DEFAULT_SAVED_QUERY_DISPLAY,
  EMPTY_SAVED_QUERY_DEFINITION,
  isNarrowedSavedQuery,
  type SavedQueryDefinition,
  type SavedQueryDisplay,
  type SavedQueryLayout,
  type SavedQueryResultsResponse,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  AppPage,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  ErrorState,
  Input,
  Label,
  LoadingState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import {
  useCreateSavedQuery,
  useDeleteSavedQuery,
  useSavedQuery,
  useSavedQueryPreview,
  useUpdateSavedQuery,
} from '@/lib/api/saved-query-queries';
import { usePersistentState } from '@/lib/use-persistent-state';

import { SavedQueryBuilder } from './saved-query-builder';
import { SavedQueryResults } from './saved-query-results';
import { SearchAnswer } from './search-answer';
import { useSearchMemory } from './search-memory';
import { SearchPreview } from './search-preview';
import { chatsSearchHref, pagesSearchHref, SearchScopeSwitch } from './search-scope-switch';

/**
 * The search area (issue #74).
 *
 * Two screens, one component, because they are the same screen with a name on
 * it: `/suche` is a question nobody has stored yet, `/suche/<id>` is one that
 * has been. Splitting them would mean keeping two copies of the builder, the
 * result list and the save flow in step, and the only difference between them
 * is which buttons the header offers.
 *
 * The results always come from the *local* definition, even for a stored
 * query, so editing a filter changes the list under it immediately instead of
 * after a save. That is also what makes "Änderungen speichern" honest: what is
 * on screen is exactly what will be stored.
 */

/** The preview switch as stored: anything but `false` keeps it on. */
function parsePreviewPreference(raw: string): boolean {
  return JSON.parse(raw) !== false;
}

/**
 * The short AI answer's switch as stored (issue #298): off unless somebody
 * switched it on, because every answer is a paid model call.
 */
function parseAnswerPreference(raw: string): boolean {
  return JSON.parse(raw) === true;
}

/** Wider with the preview beside the list, which needs the room on a desk. */
function pageWidth(previewOn: boolean): string {
  return previewOn ? 'max-w-6xl' : 'max-w-4xl';
}

const LAYOUTS: readonly SavedQueryLayout[] = ['LIST', 'TABLE', 'CARDS'];

export interface SavedQueryPageProps {
  workspaceId: string;
  /** Absent for a fresh search in the search area. */
  savedQueryId?: string;
}

export function SavedQueryPage({ workspaceId, savedQueryId }: SavedQueryPageProps) {
  const router = useRouter();
  const t = useTranslations('search.page');
  const stored = useSavedQuery(savedQueryId);
  const createSavedQuery = useCreateSavedQuery(workspaceId);
  const updateSavedQuery = useUpdateSavedQuery(workspaceId);
  const deleteSavedQuery = useDeleteSavedQuery(workspaceId);
  // `?q=` carries the words over from the palette (issue #298), so a question
  // that outgrew `Strg+K` does not have to be typed twice.
  const carried = useSearchParams().get('q');

  const [definition, setDefinition] = React.useState<SavedQueryDefinition>(() =>
    savedQueryId === undefined && carried !== null && carried.trim().length > 0
      ? { ...EMPTY_SAVED_QUERY_DEFINITION, text: carried.slice(0, 200) }
      : EMPTY_SAVED_QUERY_DEFINITION,
  );
  const [display, setDisplay] = React.useState<SavedQueryDisplay>(DEFAULT_SAVED_QUERY_DISPLAY);
  const [previewOn, setPreviewOn] = usePersistentState(
    'exocortex.search.preview',
    true,
    parsePreviewPreference,
  );
  const [answerOn, setAnswerOn] = usePersistentState(
    'exocortex.search.aiAnswer',
    false,
    parseAnswerPreference,
  );
  const { lastOpenedId, markOpened } = useSearchMemory({
    workspaceId,
    savedQueryId,
    carried,
    definition,
    setDefinition,
  });
  const [saveOpen, setSaveOpen] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  // Whatever the server has is the starting point, and only the starting
  // point: after that the form belongs to the reader. Keyed on the id and the
  // stored timestamp so another member's edit is picked up, but a keystroke is
  // not overwritten by a background refetch of unchanged data.
  const loadedFrom = React.useRef<string | null>(null);
  const savedQuery = stored.data?.savedQuery;
  React.useEffect(() => {
    if (savedQuery === undefined) return;
    const stamp = `${savedQuery.id}:${savedQuery.updatedAt}`;
    if (loadedFrom.current === stamp) return;
    loadedFrom.current = stamp;
    setDefinition(savedQuery.definition);
    setDisplay(savedQuery.display);
  }, [savedQuery]);

  // A question that narrows nothing would answer with the whole workspace on
  // every keystroke. For a stored query it is still run, because somebody
  // deliberately saved "alles, neueste zuerst" and deserves to see it.
  const worthRunning = savedQueryId !== undefined || isNarrowedSavedQuery(definition);
  const preview = useSavedQueryPreview(workspaceId, definition, worthRunning);

  const dirty =
    savedQuery !== undefined &&
    (JSON.stringify(savedQuery.definition) !== JSON.stringify(definition) ||
      JSON.stringify(savedQuery.display) !== JSON.stringify(display));

  const mutationError = [createSavedQuery.error, updateSavedQuery.error, deleteSavedQuery.error]
    .filter((error): error is Error => error !== null)
    .at(0);

  if (savedQueryId !== undefined && stored.isPending) {
    return <LoadingState variant="skeleton" rows={6} label={t('loading')} />;
  }
  if (savedQueryId !== undefined && stored.isError) {
    return <ErrorState title={t('loadFailed')} onRetry={() => void stored.refetch()} />;
  }

  return (
    <AppPage maxWidth={pageWidth(previewOn)} className="flex flex-col gap-6">
      {/* Wraps: on a phone the save button gets a line of its own instead
          of being pressed against the screen's edge (issue #354). */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="exocortex-page-title">{savedQuery?.name ?? t('title')}</h1>
          <p className="mt-1 max-w-measure text-sm text-muted-foreground">
            {savedQuery?.description ??
              (savedQueryId === undefined ? t('introFresh') : t('introStored'))}
          </p>
          <ScopeRow
            stored={savedQueryId !== undefined}
            workspaceId={workspaceId}
            text={definition.text}
          />
        </div>
        <div className="flex shrink-0 gap-2">
          {savedQueryId === undefined ? (
            <Button
              data-testid="saved-query-save"
              disabled={!isNarrowedSavedQuery(definition)}
              onClick={() => setSaveOpen(true)}
            >
              <BookmarkPlusIcon /> {t('save')}
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                data-testid="saved-query-delete"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2Icon /> {t('delete')}
              </Button>
              <Button
                data-testid="saved-query-update"
                disabled={!dirty || updateSavedQuery.isPending}
                onClick={() => {
                  void updateSavedQuery.mutateAsync({
                    savedQueryId,
                    request: { definition, display },
                  });
                }}
              >
                <SaveIcon /> {t('saveChanges')}
              </Button>
            </>
          )}
        </div>
      </div>

      {mutationError === undefined ? null : (
        <Alert variant="destructive" data-testid="saved-query-error">
          <AlertDescription>
            {messageForCode(mutationError instanceof ApiError ? mutationError.code : undefined)}
          </AlertDescription>
        </Alert>
      )}

      <SavedQueryBuilder workspaceId={workspaceId} value={definition} onChange={setDefinition} />

      {savedQuery === undefined ? null : (
        <DisplayOptions
          display={display}
          inSidebar={savedQuery.inSidebar}
          onDisplayChange={setDisplay}
          onSidebarChange={(inSidebar) => {
            void updateSavedQuery.mutateAsync({
              savedQueryId: savedQuery.id,
              request: { inSidebar },
            });
          }}
        />
      )}

      <ResultsSection
        workspaceId={workspaceId}
        text={definition.text ?? ''}
        answerOn={answerOn}
        onAnswerChange={setAnswerOn}
        preview={preview}
        display={display}
        worthRunning={worthRunning}
        lastOpenedId={lastOpenedId}
        onOpen={markOpened}
        previewOn={previewOn}
        onPreviewChange={setPreviewOn}
      />

      <SaveDialog
        open={saveOpen}
        pending={createSavedQuery.isPending}
        onOpenChange={setSaveOpen}
        onSave={(input) => {
          void createSavedQuery
            .mutateAsync({
              name: input.name,
              description: input.description.length === 0 ? null : input.description,
              definition,
              display,
              inSidebar: input.inSidebar,
            })
            .then((response) => {
              setSaveOpen(false);
              router.push(`/arbeitsbereich/${workspaceId}/suche/${response.savedQuery.id}`);
            });
        }}
      />

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteTitle')}</DialogTitle>
            <DialogDescription>{t('deleteDescription')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              data-testid="saved-query-delete-confirm"
              onClick={() => {
                if (savedQueryId === undefined) return;
                void deleteSavedQuery.mutateAsync(savedQueryId).then(() => {
                  setConfirmDelete(false);
                  router.push(`/arbeitsbereich/${workspaceId}/suche`);
                });
              }}
            >
              {t('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppPage>
  );
}

/** Pages or chats, only above a question nobody has stored yet (issue #298). */
function ScopeRow({
  stored,
  workspaceId,
  text,
}: {
  stored: boolean;
  workspaceId: string;
  text: string | null;
}) {
  if (stored) return null;
  return (
    <div className="mt-3">
      <SearchScopeSwitch
        current="pages"
        pagesHref={pagesSearchHref(workspaceId, text ?? '')}
        chatsHref={chatsSearchHref(text ?? '')}
      />
    </div>
  );
}

/**
 * How the answer is laid out, and whether the query is a smart view.
 *
 * Only for a stored query: an unsaved one has nowhere to keep either answer,
 * and offering the switch before there is a row to switch would promise
 * something the Save dialog has to ask for again anyway.
 */
function DisplayOptions({
  display,
  inSidebar,
  onDisplayChange,
  onSidebarChange,
}: {
  display: SavedQueryDisplay;
  inSidebar: boolean;
  onDisplayChange: (next: SavedQueryDisplay) => void;
  onSidebarChange: (next: boolean) => void;
}) {
  const t = useTranslations('search.page');
  return (
    <div className="flex flex-wrap items-end gap-4 border-t border-border pt-4">
      <div className="grid gap-1.5">
        <Label htmlFor="saved-query-layout">{t('layoutLabel')}</Label>
        <Select
          value={display.layout}
          onValueChange={(next) =>
            onDisplayChange({ ...display, layout: (next ?? 'LIST') as SavedQueryLayout })
          }
        >
          <SelectTrigger id="saved-query-layout" data-testid="saved-query-layout">
            <SelectValue>{() => t(`layout.${display.layout}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {LAYOUTS.map((layout) => (
              <SelectItem key={layout} value={layout}>
                {t(`layout.${layout}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Label htmlFor="saved-query-sidebar" className="gap-2 pb-2 text-sm font-normal">
        <Switch id="saved-query-sidebar" checked={inSidebar} onCheckedChange={onSidebarChange} />
        {t('inSidebar')}
      </Label>
    </div>
  );
}

/**
 * The live answer, with the readout the search palette also carries, and the
 * preview of the hit the pointer or the focus rests on beside it (issue #298).
 * The preview is for a desk: below `lg` there is no room beside the list, and
 * the hit opens as it always did.
 */
function ResultsSection({
  workspaceId,
  text,
  answerOn,
  onAnswerChange,
  preview,
  display,
  worthRunning,
  lastOpenedId,
  onOpen,
  previewOn,
  onPreviewChange,
}: {
  workspaceId: string;
  text: string;
  answerOn: boolean;
  onAnswerChange: (next: boolean) => void;
  preview: UseQueryResult<SavedQueryResultsResponse>;
  display: SavedQueryDisplay;
  worthRunning: boolean;
  lastOpenedId: string | null;
  onOpen: (documentId: string) => void;
  previewOn: boolean;
  onPreviewChange: (next: boolean) => void;
}) {
  const t = useTranslations('search.page');
  const [previewId, setPreviewId] = React.useState<string | null>(null);
  const hits = preview.data?.results ?? [];
  // The hit pointed at, else the one opened last, else the first: the pane is
  // never empty while there is something to show.
  const previewHit =
    hits.find((hit) => hit.documentId === previewId) ??
    hits.find((hit) => hit.documentId === lastOpenedId) ??
    hits[0] ??
    null;
  const showPreview = previewOn && worthRunning && hits.length > 0;

  return (
    <section className="flex flex-col gap-2 border-t border-border pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium">{t('resultsHeading')}</h2>
        <div className="flex items-center gap-4">
          {preview.data === undefined ? null : (
            <span className="exocortex-numeric text-xs text-muted-foreground">
              {`${preview.data.results.length} · ${preview.data.tookMs} ms · ${preview.data.adapter}`}
            </span>
          )}
          <Label htmlFor="search-answer-switch" className="gap-2 text-xs font-normal">
            <Switch
              id="search-answer-switch"
              data-testid="search-answer-switch"
              checked={answerOn}
              onCheckedChange={onAnswerChange}
            />
            {t('answerSwitch')}
          </Label>
          <Label
            htmlFor="search-preview-switch"
            className="hidden gap-2 text-xs font-normal lg:flex"
          >
            <Switch
              id="search-preview-switch"
              data-testid="search-preview-switch"
              checked={previewOn}
              onCheckedChange={onPreviewChange}
            />
            {t('previewSwitch')}
          </Label>
        </div>
      </div>

      {answerOn && text.trim().length > 0 ? (
        <SearchAnswer workspaceId={workspaceId} text={text} />
      ) : null}

      <div
        className={
          showPreview ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]' : 'flex flex-col'
        }
      >
        <ResultsBody
          preview={preview}
          display={display}
          worthRunning={worthRunning}
          lastOpenedId={lastOpenedId}
          onOpen={onOpen}
          onPreview={setPreviewId}
        />
        {showPreview ? (
          <aside
            aria-label={t('previewLabel')}
            className="sticky top-4 hidden max-h-[calc(100dvh-6rem)] min-h-[20rem] flex-col self-start overflow-hidden rounded-md border border-border lg:flex"
          >
            <SearchPreview hit={previewHit} />
          </aside>
        ) : null}
      </div>
    </section>
  );
}

function ResultsBody({
  preview,
  display,
  worthRunning,
  lastOpenedId,
  onOpen,
  onPreview,
}: {
  preview: UseQueryResult<SavedQueryResultsResponse>;
  display: SavedQueryDisplay;
  worthRunning: boolean;
  lastOpenedId: string | null;
  onOpen: (documentId: string) => void;
  onPreview: (documentId: string) => void;
}) {
  const t = useTranslations('search.page');
  if (!worthRunning) {
    return <EmptyState title={t('noQueryTitle')} description={t('noQueryDescription')} />;
  }
  if (preview.isPending) {
    return <LoadingState variant="skeleton" rows={5} label={t('resultsLoading')} />;
  }
  if (preview.isError) {
    return (
      <ErrorState
        title={t('queryFailed')}
        description={
          preview.error instanceof ApiError ? messageForCode(preview.error.code) : undefined
        }
        onRetry={() => void preview.refetch()}
      />
    );
  }
  return (
    <SavedQueryResults
      hits={preview.data.results}
      display={display}
      truncated={preview.data.truncated}
      lastOpenedId={lastOpenedId}
      onOpen={onOpen}
      onPreview={onPreview}
      className="min-w-0"
    />
  );
}

function SaveDialog({
  open,
  pending,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: { name: string; description: string; inSidebar: boolean }) => void;
}) {
  const t = useTranslations('search.page.saveDialog');
  const tPage = useTranslations('search.page');
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [inSidebar, setInSidebar] = React.useState(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="saved-query-name">{t('nameLabel')}</Label>
            <Input
              id="saved-query-name"
              autoFocus
              value={name}
              data-testid="saved-query-name"
              placeholder={t('namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="saved-query-description">{t('descriptionLabel')}</Label>
            <Textarea
              id="saved-query-description"
              rows={2}
              value={description}
              placeholder={t('descriptionPlaceholder')}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <Label htmlFor="saved-query-new-sidebar" className="gap-2 text-sm font-normal">
            <Switch
              id="saved-query-new-sidebar"
              checked={inSidebar}
              onCheckedChange={setInSidebar}
            />
            {t('inSidebar')}
          </Label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {tPage('cancel')}
          </Button>
          <Button
            data-testid="saved-query-save-submit"
            disabled={name.trim().length === 0 || pending}
            onClick={() =>
              onSave({ name: name.trim(), description: description.trim(), inSidebar })
            }
          >
            {t('submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
