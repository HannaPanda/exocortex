'use client';

import { ArrowRightIcon, BookmarkIcon, InboxIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type CaptureRequest, type CaptureResponse, type Workspace } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  AppPage,
  Button,
  Checkbox,
  ErrorState,
  Input,
  Label,
  LoadingState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import { useCapture, useClip } from '@/lib/api/inbox-queries';
import { useWorkspaces } from '@/lib/api/workspace-queries';
import { bookmarkletFor, type SharedContent } from '@/lib/share-target';

/**
 * The receiving end of a share and of the bookmarklet (issue #72).
 *
 * It is a form and not a dialog because it is where the operating system drops
 * someone: the window may hold nothing else, and there is no page behind it to
 * go back to. Everything in it is already filled in, so the fast path is one
 * button, and the slow path is editing what was shared before saving it.
 *
 * Reading the whole article is a checkbox and not the default. It is the only
 * thing here that opens a browser on the server, and a share from a phone
 * should not quietly start one.
 */
export function ClipForm({ shared }: { shared: SharedContent }) {
  const t = useTranslations('dialogs.clip');
  const workspaces = useWorkspaces();
  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);
  const [title, setTitle] = React.useState(shared.title ?? '');
  const [text, setText] = React.useState(shared.text ?? '');
  const [fetchPage, setFetchPage] = React.useState(false);
  const [saved, setSaved] = React.useState<CaptureResponse | null>(null);

  // The first workspace, until someone picks another one. The same rule the
  // workspace landing follows, and for the same reason: with one workspace
  // there is nothing to decide, and a share target that asks anyway is a share
  // target nobody uses.
  const chosen = workspaceId ?? workspaces.data?.[0]?.id;

  const clip = useClip(chosen);
  const capture = useCapture(chosen);
  const pending = clip.isPending || capture.isPending;
  const error = clip.error ?? capture.error;
  const isClip = shared.url !== null;

  const save = (): void => {
    if (chosen === undefined || pending) return;
    const note = text.trim();
    const named = title.trim();

    const request =
      shared.url === null
        ? capture.mutateAsync(captureFrom(named, note))
        : clip.mutateAsync({
            url: shared.url,
            fetchPage,
            ...(named.length > 0 ? { title: named } : {}),
            ...(note.length > 0 ? { selection: note } : {}),
          });

    void request.then(setSaved).catch(() => {
      // Shown from `error` below. Nothing typed is lost: the fields keep what
      // they hold, which is the whole content of this window.
    });
  };

  if (workspaces.isPending) return <LoadingState label={t('loading')} />;
  if (workspaces.isError) return <ErrorState onRetry={() => void workspaces.refetch()} />;

  return (
    // Its own scroll container, because `AppMain` clips (issue #347): with a long
    // selection in the bookmarklet's small window the save button was below the
    // fold with no way to reach it.
    <AppPage maxWidth="max-w-xl" className="flex flex-col gap-4 py-6" data-testid="clip-form">
      <div className="flex flex-col gap-1">
        <h1 className="exocortex-page-title">{isClip ? t('titleClip') : t('titleCapture')}</h1>
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
      </div>

      {error === null ? null : (
        <Alert variant="destructive" data-testid="clip-error">
          <AlertDescription>
            {messageForCode(error instanceof ApiError ? error.code : undefined)}
          </AlertDescription>
        </Alert>
      )}

      {shared.url === null ? null : (
        <p className="truncate text-sm text-muted-foreground" data-testid="clip-url">
          {shared.url}
        </p>
      )}

      <WorkspacePicker
        workspaces={workspaces.data}
        chosen={chosen}
        onChoose={(next) => setWorkspaceId(next)}
      />

      <ClipFields
        isClip={isClip}
        title={title}
        text={text}
        fetchPage={fetchPage}
        onTitle={setTitle}
        onText={setText}
        onFetchPage={setFetchPage}
      />

      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={pending || chosen === undefined} data-testid="clip-submit">
          {isClip ? t('submitClip') : t('submitCapture')}
        </Button>
        {fetchPage ? (
          <span className="text-xs text-muted-foreground">{t('fetchPageHint')}</span>
        ) : null}
      </div>

      <SavedNotice saved={saved} workspaceId={chosen ?? ''} />

      {isClip || shared.text !== null ? null : <BookmarkletCard />}
    </AppPage>
  );
}

/**
 * A share with no address at all is an ordinary capture, and an empty one is
 * not worth a page, so the title stands in when nothing else was sent.
 */
function captureFrom(title: string, note: string): CaptureRequest {
  return {
    text: note.length > 0 ? note : title,
    ...(title.length > 0 ? { title } : {}),
  };
}

/** Nothing to choose with one workspace, which is the common case. */
function WorkspacePicker({
  workspaces,
  chosen,
  onChoose,
}: {
  workspaces: Workspace[];
  chosen: string | undefined;
  onChoose: (workspaceId: string) => void;
}) {
  const t = useTranslations('dialogs.clip');
  if (workspaces.length < 2) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="clip-workspace">{t('workspaceLabel')}</Label>
      <Select value={chosen ?? ''} onValueChange={(next) => onChoose(next as string)}>
        <SelectTrigger id="clip-workspace" data-testid="clip-workspace">
          {/* Base UI shows the raw id without this. */}
          <SelectValue>
            {() => workspaces.find((it) => it.id === chosen)?.name ?? t('workspacePlaceholder')}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {workspaces.map((workspace) => (
            <SelectItem key={workspace.id} value={workspace.id}>
              {workspace.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ClipFields({
  isClip,
  title,
  text,
  fetchPage,
  onTitle,
  onText,
  onFetchPage,
}: {
  isClip: boolean;
  title: string;
  text: string;
  fetchPage: boolean;
  onTitle: (value: string) => void;
  onText: (value: string) => void;
  onFetchPage: (value: boolean) => void;
}) {
  const t = useTranslations('dialogs.clip');
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="clip-title">{t('titleLabel')}</Label>
        <Input
          id="clip-title"
          value={title}
          placeholder={t('titlePlaceholder')}
          data-testid="clip-title"
          onChange={(event) => onTitle(event.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="clip-text">{isClip ? t('selectionLabel') : t('noteLabel')}</Label>
        <Textarea
          id="clip-text"
          rows={8}
          // The field grows with its text, but only so far: past this it
          // scrolls inside itself, so the save button below stays in view.
          className="max-h-80 overflow-y-auto"
          value={text}
          placeholder={isClip ? t('selectionPlaceholder') : t('notePlaceholder')}
          data-testid="clip-text"
          onChange={(event) => onText(event.target.value)}
        />
      </div>

      {isClip ? (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={fetchPage}
            data-testid="clip-fetch"
            onCheckedChange={(checked) => onFetchPage(checked === true)}
          />
          {t('fetchPage')}
        </label>
      ) : null}
    </>
  );
}

function SavedNotice({
  saved,
  workspaceId,
}: {
  saved: CaptureResponse | null;
  workspaceId: string;
}) {
  const t = useTranslations('dialogs.clip');
  if (saved === null) return null;
  return (
    <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <InboxIcon className="size-4 shrink-0" />
      <span className="truncate" data-testid="clip-saved">
        {t('saved', { title: saved.document.title })}
      </span>
      <Link
        href={`/arbeitsbereich/${workspaceId}/seite/${saved.document.id}`}
        className="ml-auto flex shrink-0 items-center gap-1 text-foreground hover:underline"
        data-testid="clip-open"
      >
        {t('open')} <ArrowRightIcon className="size-3.5" />
      </Link>
    </p>
  );
}

/**
 * Only shown when this page was opened with nothing to save, which is what
 * happens when somebody came here to set the clipper up rather than to use it.
 * The address is read at the moment of the click: a bookmarklet built into the
 * server-rendered markup would point at whatever host built it, and this one
 * has to point at the deployment the person is actually looking at.
 */
function BookmarkletCard() {
  const t = useTranslations('dialogs.clip');
  const anchor = React.useRef<HTMLAnchorElement>(null);

  React.useEffect(() => {
    // Set through the DOM rather than as a prop: React refuses to render a
    // `javascript:` href, and a bookmark is a link or it is nothing.
    anchor.current?.setAttribute('href', bookmarkletFor(window.location.origin));
  }, []);

  return (
    <div className="mt-4 flex flex-col gap-3 rounded-lg border border-border p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <BookmarkIcon className="size-4" /> {t('bookmarkletTitle')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('bookmarkletIntro')}</p>
      <a
        ref={anchor}
        data-testid="clip-bookmarklet"
        className="w-fit rounded-md border border-border bg-muted px-3 py-1.5 text-sm font-medium"
        onClick={(event) => event.preventDefault()}
      >
        {t('bookmarkletLink')}
      </a>
      <Button
        variant="ghost"
        size="sm"
        className="w-fit"
        onClick={() => {
          void navigator.clipboard.writeText(bookmarkletFor(window.location.origin));
        }}
      >
        {t('copyCode')}
      </Button>
    </div>
  );
}
