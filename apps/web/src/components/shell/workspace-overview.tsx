'use client';

import {
  FileTextIcon,
  Heading1Icon,
  LayoutDashboardIcon,
  Link2OffIcon,
  type LucideIcon,
  MessageSquareIcon,
  PaperclipIcon,
  PlusIcon,
  SettingsIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useNow, useTranslations } from 'next-intl';
import * as React from 'react';

import {
  DEFAULT_OVERVIEW_LAYOUT,
  isOverviewPinKey,
  type OverviewAttention,
  type OverviewBlock,
  type OverviewDocument,
  type OverviewPin,
  type StartPageEntry,
  type StartPageEntryKey,
  type WorkspaceOverviewResponse,
} from '@exocortex/contracts';
import {
  AppPage,
  Button,
  EmptyState,
  ErrorState,
  Leader,
  SectionRule,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@exocortex/ui';

import { ChatStarter } from '@/components/ai/chat-starter';
import { RowPeekProvider } from '@/components/database/row-peek';
import { RowPeekPanel } from '@/components/database/row-peek-panel';
import { DocumentIcon } from '@/components/document/document-icon';
import { useOverviewCommands } from '@/components/palette/overview-commands';
import { useSettingsDialog } from '@/components/settings-dialog/settings-dialog-context';
import { useCreateDocument } from '@/lib/api/document-queries';
import {
  useUnpinFromOverview,
  useWorkspaceOverviewArrangement,
  type WorkspaceOverviewArrangement,
} from '@/lib/api/overview-pin-queries';
import { useWorkspaceOverview } from '@/lib/api/workspace-queries';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';
import { isPlainClick } from '@/lib/plain-click';

import { OverviewPinChooser } from './overview-pin-chooser';
import { OverviewPinnedBox, pinLabel } from './overview-pinned-box';
import { RecentChatsSection, UpcomingSection } from './workspace-overview-extras';
import {
  OVERVIEW_WIDTH_CLASS,
  OverviewArrangeBar,
  OverviewBlocks,
} from './workspace-overview-layout';

/**
 * The landing view of a workspace.
 *
 * It deliberately does not list pages: the sidebar tree already does that, and
 * better. What the tree cannot show is *time* — it is sorted by structure — so
 * this view is a readout of recency and loose ends instead. No cards: a card
 * around a list is a box around information that already had a shape.
 */

type Formatter = ReturnType<typeof useFormatter>;
type OverviewTranslator = ReturnType<typeof useTranslations<'shell.workspaceOverview'>>;

/**
 * The one-line readout under the title.
 *
 * A zero is dropped rather than printed: "0 Datenbanken · 0 B" is four words
 * that say nothing happened, and a readout that reports absences is noise a
 * reader has to filter every single time they open the workspace.
 */
function formatPulse(
  stats: WorkspaceOverviewResponse['stats'],
  t: OverviewTranslator,
  format: Formatter,
): string {
  const parts = [t('pulsePages', { count: stats.pageCount })];
  if (stats.databaseCount > 0) {
    parts.push(t('pulseDatabases', { count: stats.databaseCount }));
  }
  if (stats.editedThisWeek > 0) {
    parts.push(t('pulseEditedThisWeek', { count: stats.editedThisWeek }));
  }
  if (stats.attachmentBytes > 0) parts.push(formatBytes(stats.attachmentBytes, format));
  return parts.join(' · ');
}

/**
 * The text recognition's progress, a second line under the readout while
 * files are still to be read (issue #272): during a bulk import this is the
 * answer to "how far is it", and when nothing is outstanding it is absent.
 */
function formatTextExtraction(
  extraction: WorkspaceOverviewResponse['textExtraction'],
  t: OverviewTranslator,
): string | null {
  if (extraction.queued === 0 && extraction.waiting === 0) return null;
  const parts: string[] = [];
  if (extraction.queued > 0) parts.push(t('textExtractionQueued', { count: extraction.queued }));
  if (extraction.waiting > 0) {
    parts.push(t('textExtractionWaiting', { count: extraction.waiting }));
  }
  if (extraction.readLastHour > 0) {
    parts.push(t('textExtractionPace', { count: extraction.readLastHour }));
    if (extraction.queued > 0) {
      const hours = Math.ceil(extraction.queued / extraction.readLastHour);
      parts.push(t('textExtractionRemaining', { hours }));
    }
  }
  return t('textExtraction', { details: parts.join(' · ') });
}

function TextExtractionLine({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p
      className="exocortex-numeric mt-0.5 text-xs text-muted-foreground"
      data-testid="overview-text-extraction"
    >
      {text}
    </p>
  );
}

function documentHref(workspaceId: string, documentId: string): string {
  return `/arbeitsbereich/${workspaceId}/seite/${documentId}`;
}

/** "Technik › Server". Empty at top level, and then it renders nothing. */
function DocumentPath({ path }: { path: OverviewDocument['path'] }) {
  if (path.length === 0) return null;
  return (
    <span className="block truncate text-xs text-muted-foreground">
      {path.map((entry) => entry.title).join(' › ')}
    </span>
  );
}

function RecentRow({
  workspaceId,
  document,
}: {
  workspaceId: string;
  document: WorkspaceOverviewResponse['recentlyEdited'][number];
}) {
  const t = useTranslations('shell.workspaceOverview');
  const format = useFormatter();
  const now = useNow();
  return (
    <li>
      <Link
        href={documentHref(workspaceId, document.id)}
        data-testid={`overview-page-${document.id}`}
        className="-mx-2 flex items-start gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-accent"
      >
        <DocumentIcon
          icon={document.icon}
          iconColor={document.iconColor}
          type={document.type}
          className="size-4 shrink-0 translate-y-0.5 text-sm text-muted-foreground"
        />
        <span className="min-w-0 flex-1">
          {/* Title and time share one baseline with the leader between them; the
              path hangs underneath, so the leader never runs through it. */}
          <span className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">{document.title}</span>
            <Leader />
            <time
              dateTime={document.editedAt}
              title={
                document.editedByName === null
                  ? undefined
                  : t('lastEditedBy', { name: document.editedByName })
              }
              className="exocortex-numeric shrink-0 text-xs text-muted-foreground"
            >
              {format.relativeTime(new Date(document.editedAt), now)}
            </time>
          </span>
          <DocumentPath path={document.path} />
        </span>
      </Link>
    </li>
  );
}

/**
 * One kind of loose end: how many, and the first few places to go.
 *
 * The count wears amber because it is the one thing on this screen that is
 * *happening*; everything else is a place. A count of zero is never drawn, so
 * the block stays empty until it has something to say.
 */
function AttentionRow({
  workspaceId,
  icon: Icon,
  labelKey,
  item,
}: {
  workspaceId: string;
  icon: LucideIcon;
  labelKey: 'openComments' | 'brokenLinks' | 'stalledAttachments' | 'duplicateTitleHeadings';
  item: OverviewAttention;
}) {
  const t = useTranslations('shell.workspaceOverview');
  if (item.count === 0) return null;
  return (
    <li>
      <span className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-sm">
          {t.rich(labelKey, {
            count: item.count,
            number: (chunks) => (
              <span className="exocortex-numeric font-medium text-primary-text">{chunks}</span>
            ),
          })}
        </span>
      </span>
      <span className="mt-0.5 ml-6 flex flex-wrap gap-x-3 gap-y-0.5">
        {item.documents.map((document) => (
          <Link
            key={document.id}
            href={documentHref(workspaceId, document.id)}
            className="truncate text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
          >
            {document.title}
          </Link>
        ))}
      </span>
    </li>
  );
}

/** A database as a control, not a card: a chip you press to open the table. */
function DatabaseChip({
  workspaceId,
  database,
}: {
  workspaceId: string;
  database: WorkspaceOverviewResponse['databases'][number];
}) {
  const format = useFormatter();
  return (
    <Link
      href={documentHref(workspaceId, database.id)}
      className="inline-flex max-w-full items-center gap-2 rounded-md border border-border px-2.5 py-1.5 transition-colors hover:border-border-strong hover:bg-accent"
    >
      <DocumentIcon
        icon={database.icon}
        iconColor={database.iconColor}
        type={database.type}
        className="size-4 shrink-0 text-sm text-muted-foreground"
      />
      <span className="truncate text-sm font-medium">{database.title}</span>
      <span className="exocortex-numeric shrink-0 text-xs text-muted-foreground">
        {format.number(database.rowCount)}
      </span>
    </Link>
  );
}

/**
 * A top-level page with the size of its branch, set like a table of contents:
 * the dotted leader carries the eye across to the number, which is what a
 * two-column list of counts otherwise fails to do.
 */
function SectionRow({
  workspaceId,
  section,
}: {
  workspaceId: string;
  section: WorkspaceOverviewResponse['sections'][number];
}) {
  const format = useFormatter();
  return (
    <li>
      <Link
        href={documentHref(workspaceId, section.id)}
        className="-mx-2 flex items-baseline gap-2 rounded-md px-2 py-1 transition-colors hover:bg-accent"
      >
        <DocumentIcon
          icon={section.icon}
          iconColor={section.iconColor}
          type={section.type}
          className="size-4 shrink-0 translate-y-0.5 text-sm text-muted-foreground"
        />
        <span className="truncate text-sm">{section.title}</span>
        <Leader />
        <span className="exocortex-numeric shrink-0 text-xs text-muted-foreground">
          {format.number(section.descendantCount)}
        </span>
      </Link>
    </li>
  );
}

export function WorkspaceOverview({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations('shell.workspaceOverview');
  const settings = useSettingsDialog();
  const format = useFormatter();
  const router = useRouter();
  const overview = useWorkspaceOverview(workspaceId);
  const createDocument = useCreateDocument(workspaceId);
  const arrangement = useWorkspaceOverviewArrangement(workspaceId);
  const unpin = useUnpinFromOverview(workspaceId);
  const tPins = useTranslations('shell.overviewPins');
  const [arranging, setArranging] = React.useState(false);
  const [choosing, setChoosing] = React.useState(false);
  const pinTitle = React.useCallback((pin: OverviewPin) => pinLabel(pin, tPins), [tPins]);
  useOverviewCommands({
    arranging,
    onArrange: setArranging,
    arrangement,
    onPin: () => setChoosing(true),
    onUnpin: (pin) => unpin.mutate(pin.id),
    pinTitle,
  });

  const createPage = React.useCallback(() => {
    void createDocument
      .mutateAsync({ title: t('untitledPage'), type: 'PAGE', parentId: null })
      .then((document) => router.push(documentHref(workspaceId, document.id)));
  }, [createDocument, router, t, workspaceId]);

  // The width class is one of three literals, so the Tailwind scanner sees
  // each of them in `workspace-overview-layout.tsx`.
  const maxWidth = OVERVIEW_WIDTH_CLASS[arrangement.layout?.width ?? 'narrow'];

  if (overview.isError) {
    return (
      <AppPage maxWidth={maxWidth}>
        <ErrorState onRetry={() => void overview.refetch()} />
      </AppPage>
    );
  }

  const data = overview.data;
  // The start page waits for its arrangement, so the boxes do not jump into
  // their place a moment later; one that cannot be read is the default.
  const entries: readonly StartPageEntry[] | undefined = arrangement.failed
    ? DEFAULT_OVERVIEW_LAYOUT.blocks
    : arrangement.layout?.blocks;

  return (
    // A row of a pinned database opens beside the start page, as it would
    // beside its own (issue #432); the panel needs the whole height.
    <RowPeekProvider workspaceId={workspaceId} documentId={workspaceId}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col pr-[var(--row-peek-inset,0px)]">
          <AppPage maxWidth={maxWidth}>
            <header className="mb-10 flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                {/* No `truncate`: `.exocortex-page-title` already answers a long name
              by breaking inside it and balancing the wrap, and an ellipsis here
              would hide the end of the one word that says where you are. The
              wrapper keeps `min-w-0` so the wrap happens instead of pushing the
              actions off the row. */}
                <h1 className="exocortex-page-title">{data?.workspaceName ?? t('title')}</h1>
                {data === undefined ? (
                  <Skeleton className="mt-2 h-4 w-72" />
                ) : (
                  <p className="exocortex-numeric mt-1 text-xs text-muted-foreground">
                    {formatPulse(data.stats, t, format)}
                  </p>
                )}
                {data === undefined ? null : (
                  <TextExtractionLine text={formatTextExtraction(data.textExtraction, t)} />
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('arrangeLabel')}
                        aria-pressed={arranging}
                        data-testid="overview-arrange"
                        onClick={() => setArranging((value) => !value)}
                      >
                        <LayoutDashboardIcon />
                      </Button>
                    }
                  />
                  <TooltipContent>{t('arrangeLabel')}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('settingsLabel')}
                        data-testid="open-workspace-settings"
                        render={
                          <Link
                            href={settings.href('workspace')}
                            onClick={(event) => {
                              if (!isPlainClick(event)) return;
                              event.preventDefault();
                              settings.open('workspace');
                            }}
                          />
                        }
                      >
                        <SettingsIcon />
                      </Button>
                    }
                  />
                  <TooltipContent>{t('settings')}</TooltipContent>
                </Tooltip>
                <Button size="sm" data-testid="overview-create-page" onClick={createPage}>
                  <PlusIcon /> {t('createPage')}
                </Button>
              </div>
            </header>

            {arranging ? (
              <OverviewArrangeBar
                arrangement={arrangement}
                onPin={() => setChoosing(true)}
                onDone={() => setArranging(false)}
              />
            ) : null}

            {/* Above "Weitermachen": asking something is as much a way into the
          workspace as going back to a page (issue #288). */}
            <ChatStarter workspaceId={workspaceId} />

            {data === undefined || entries === undefined ? (
              <div className="flex flex-col gap-3" role="status" aria-label={t('loading')}>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-8 w-full" />
                ))}
              </div>
            ) : (
              <WorkspaceOverviewBody
                workspaceId={workspaceId}
                data={data}
                onCreatePage={createPage}
                arrangement={arrangement}
                entries={entries}
                pins={arrangement.layout?.pins ?? []}
                onUnpin={(pin) => unpin.mutate(pin.id)}
                arranging={arranging}
              />
            )}
          </AppPage>
        </div>
        <RowPeekPanel />
      </div>
      <OverviewPinChooser
        workspaceId={workspaceId}
        open={choosing}
        onOpenChange={setChoosing}
        databases={data?.databases ?? []}
        recentPages={data?.recentlyEdited ?? []}
      />
    </RowPeekProvider>
  );
}

/** "Liegen geblieben": nothing at all while there is no loose end. */
function AttentionSection({
  workspaceId,
  attention,
}: {
  workspaceId: string;
  attention: WorkspaceOverviewResponse['attention'];
}) {
  const t = useTranslations('shell.workspaceOverview');
  const hasAttention =
    attention.openComments.count > 0 ||
    attention.brokenLinks.count > 0 ||
    attention.stalledAttachments.count > 0 ||
    attention.duplicateTitleHeadings.count > 0;
  if (!hasAttention) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="overview-attention">
      <SectionRule>
        <span id="overview-attention">{t('attention')}</span>
      </SectionRule>
      <ul className="flex flex-col gap-3">
        <AttentionRow
          workspaceId={workspaceId}
          icon={MessageSquareIcon}
          labelKey="openComments"
          item={attention.openComments}
        />
        <AttentionRow
          workspaceId={workspaceId}
          icon={Link2OffIcon}
          labelKey="brokenLinks"
          item={attention.brokenLinks}
        />
        <AttentionRow
          workspaceId={workspaceId}
          icon={PaperclipIcon}
          labelKey="stalledAttachments"
          item={attention.stalledAttachments}
        />
        <AttentionRow
          workspaceId={workspaceId}
          icon={Heading1Icon}
          labelKey="duplicateTitleHeadings"
          item={attention.duplicateTitleHeadings}
        />
      </ul>
    </section>
  );
}

/**
 * The blocks. Split out from the shell above so the loading and error
 * paths stay readable, and so this half never renders without data.
 *
 * Which block goes where is the reader's (issue #375): this only says what
 * each one draws, and `OverviewBlocks` lays them out in the reader's order
 * and sizes. The default keeps the old reading: where the reader was (pages,
 * then chats) on the left, what is coming or waiting (dates, then loose
 * ends) beside it, then the databases and the sections across the page.
 */
function WorkspaceOverviewBody({
  workspaceId,
  data,
  onCreatePage,
  arrangement,
  entries,
  pins,
  onUnpin,
  arranging,
}: {
  workspaceId: string;
  data: WorkspaceOverviewResponse;
  onCreatePage: () => void;
  arrangement: WorkspaceOverviewArrangement;
  entries: readonly StartPageEntry[];
  pins: readonly OverviewPin[];
  onUnpin: (pin: OverviewPin) => void;
  arranging: boolean;
}) {
  const t = useTranslations('shell.workspaceOverview');
  const tPins = useTranslations('shell.overviewPins');

  if (data.recentlyEdited.length === 0 && pins.length === 0 && !arranging) {
    return (
      <EmptyState
        title={t('emptyTitle')}
        description={t('emptyDescription')}
        icon={FileTextIcon}
        action={{ label: t('emptyAction'), onClick: onCreatePage }}
      />
    );
  }

  const labels: Record<OverviewBlock, string> = {
    recent: t('recent'),
    upcoming: t('upcoming'),
    chats: t('chats'),
    attention: t('attention'),
    databases: t('databases'),
    sections: t('sections'),
  };

  const content: Record<OverviewBlock, React.ReactNode> = {
    recent:
      data.recentlyEdited.length === 0 ? null : (
        <section className="flex flex-col gap-3" aria-labelledby="overview-recent">
          <SectionRule>
            <span id="overview-recent">{t('recent')}</span>
          </SectionRule>
          <ul className="flex flex-col">
            {data.recentlyEdited.map((document) => (
              <RecentRow key={document.id} workspaceId={workspaceId} document={document} />
            ))}
          </ul>
        </section>
      ),
    upcoming: <UpcomingSection workspaceId={workspaceId} entries={data.upcoming.entries} />,
    chats: <RecentChatsSection workspaceId={workspaceId} />,
    attention: <AttentionSection workspaceId={workspaceId} attention={data.attention} />,
    databases:
      data.databases.length === 0 ? null : (
        <section className="flex flex-col gap-3" aria-labelledby="overview-databases">
          <SectionRule>
            <span id="overview-databases">{t('databases')}</span>
          </SectionRule>
          <div className="flex flex-wrap gap-2">
            {data.databases.map((database) => (
              <DatabaseChip key={database.id} workspaceId={workspaceId} database={database} />
            ))}
          </div>
        </section>
      ),
    sections:
      data.sections.length === 0 ? null : (
        <section className="flex flex-col gap-3" aria-labelledby="overview-sections">
          <SectionRule>
            <span id="overview-sections">{t('sections')}</span>
          </SectionRule>
          {/* Two columns once the block itself is wide enough, whatever the
              screen: a section block a third wide stays one column. The one
              column is `minmax(0,1fr)` rather than the implicit `auto`, which
              widens to the longest title's row (issue #354). */}
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-x-8 @lg:grid-cols-2">
            {data.sections.map((section) => (
              <SectionRow key={section.id} workspaceId={workspaceId} section={section} />
            ))}
          </ul>
        </section>
      ),
  };

  const pinOf = (key: StartPageEntryKey): OverviewPin | undefined =>
    pins.find((pin) => pin.key === key);

  return (
    <OverviewBlocks
      arrangement={arrangement}
      entries={entries}
      arranging={arranging}
      labelOf={(key) => {
        if (!isOverviewPinKey(key)) return labels[key];
        const pin = pinOf(key);
        return pin === undefined ? tPins('unavailableTitle') : pinLabel(pin, tPins);
      }}
      contentOf={(key) => {
        if (!isOverviewPinKey(key)) return content[key];
        const pin = pinOf(key);
        return pin === undefined ? null : (
          <OverviewPinnedBox workspaceId={workspaceId} pin={pin} onRemove={() => onUnpin(pin)} />
        );
      }}
      onRemove={(key) => {
        const pin = pinOf(key);
        if (pin !== undefined) onUnpin(pin);
      }}
    />
  );
}
