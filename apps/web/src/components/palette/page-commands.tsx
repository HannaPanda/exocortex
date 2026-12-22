'use client';

import {
  BotIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileArchiveIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderTreeIcon,
  HistoryIcon,
  ImageIcon,
  LayoutDashboardIcon,
  LayoutTemplateIcon,
  LinkIcon,
  ListTreeIcon,
  PaletteIcon,
  PaperclipIcon,
  PencilIcon,
  RotateCcwIcon,
  RulerIcon,
  SearchIcon,
  Share2Icon,
  SlidersHorizontalIcon,
  SmileIcon,
  SparklesIcon,
  TableIcon,
  TextIcon,
  TrashIcon,
  UploadIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  DOCUMENT_COVER_PRESETS,
  type DocumentCoverPreset,
  type DocumentDetail,
  type DocumentLayout,
  type DocumentTreeNode,
} from '@exocortex/contracts';

import { hasPageCover } from '@/components/document/cover-gallery';
import { DocumentIcon } from '@/components/document/document-icon';
import { pathLevels } from '@/components/shell/path-levels';
import { documentHref } from '@/lib/document-href';

import { useLatest, usePaletteContribution } from './contributions';
import { keywordsOf, type PaletteCommand } from './palette-command';
import { type PaletteRequest } from './palette-requests';

const ICON = 'size-4 text-muted-foreground';

type PageT = ReturnType<typeof useTranslations<'shell.paletteCommands.page'>>;

const LAYOUTS: readonly { layout: DocumentLayout; key: 'Narrow' | 'Wide' | 'Full' }[] = [
  { layout: 'narrow', key: 'Narrow' },
  { layout: 'wide', key: 'Wide' },
  { layout: 'full', key: 'Full' },
];

export interface PageBodyHandlers {
  ask: (request: PaletteRequest) => void;
  setLayout: (layout: DocumentLayout) => void;
  /** A cover from the gallery (issue #335). */
  setCoverPreset: (preset: DocumentCoverPreset) => void;
  setOverview: (on: boolean) => void;
  setDescriptionHidden: (hidden: boolean) => void;
  openProperties: () => void;
  createChild: (type: 'PAGE' | 'COLLECTION') => void;
  copyLink: () => void;
  exportMarkdown: () => void;
  openRender: () => void;
  openImport: () => void;
  /** The Notion import below this page (issue #390). */
  openNotionImport: () => void;
}

function command(
  id: string,
  label: string,
  keywords: string,
  icon: React.ReactNode,
  run: () => void,
): PaletteCommand {
  return { id: `page-${id}`, group: 'page', label, icon, keywords: keywordsOf(keywords), run };
}

/** The same, under "Erstellen": it makes something new beneath the page. */
function creating(pageCommand: PaletteCommand): PaletteCommand {
  return { ...pageCommand, group: 'create' };
}

/** What the page is for (issue #451): write it, fold it away or back. */
function descriptionCommands(
  detail: DocumentDetail,
  handlers: React.RefObject<PageBodyHandlers>,
  t: PageT,
): PaletteCommand[] {
  const written = detail.description != null;
  const hidden = detail.descriptionHidden === true;
  const edit = command(
    'edit-description',
    t(written ? 'editDescription' : 'addDescription'),
    t('descriptionKeywords'),
    <TextIcon className={ICON} />,
    () => handlers.current.ask('edit-description'),
  );
  if (!written) return [edit];
  return [
    edit,
    command(
      'toggle-description',
      t(hidden ? 'showDescription' : 'hideDescription'),
      t('descriptionKeywords'),
      hidden ? <EyeIcon className={ICON} /> : <EyeOffIcon className={ICON} />,
      () => handlers.current.setDescriptionHidden(!hidden),
    ),
  ];
}

/**
 * What can be done to the open page from its body: its title, symbol, cover,
 * width, overview, properties, children and files (issue #148).
 *
 * Offered only where it would work: a page somebody may only read gets the
 * link and the export, an archived page nothing that changes it. Every `run`
 * goes through `handlers`, which the page keeps current, so the list itself
 * only changes when the page does.
 */
export function pageBodyCommands(
  detail: DocumentDetail,
  writable: boolean,
  handlers: React.RefObject<PageBodyHandlers>,
  t: PageT,
): PaletteCommand[] {
  const h = (): PageBodyHandlers => handlers.current;
  const commands: PaletteCommand[] = [
    command('copy-link', t('copyLink'), t('copyLinkKeywords'), <LinkIcon className={ICON} />, () =>
      h().copyLink(),
    ),
    command(
      'properties',
      t('properties'),
      t('propertiesKeywords'),
      <SlidersHorizontalIcon className={ICON} />,
      () => h().openProperties(),
    ),
    command(
      'export',
      t('exportMarkdown'),
      t('exportMarkdownKeywords'),
      <DownloadIcon className={ICON} />,
      () => h().exportMarkdown(),
    ),
    command('render', t('render'), t('renderKeywords'), <FileTextIcon className={ICON} />, () =>
      h().openRender(),
    ),
  ];
  if (!writable) return commands;

  commands.push(
    command('rename', t('rename'), t('renameKeywords'), <PencilIcon className={ICON} />, () =>
      h().ask('rename'),
    ),
    // A database offers its own two beside its views (issue #341).
    ...(detail.type === 'COLLECTION' ? [] : descriptionCommands(detail, handlers, t)),
    command('icon', t('changeIcon'), t('changeIconKeywords'), <SmileIcon className={ICON} />, () =>
      h().ask('change-icon'),
    ),
    command(
      'cover-upload',
      hasPageCover(detail) ? t('replaceCover') : t('addCover'),
      t('coverKeywords'),
      <ImageIcon className={ICON} />,
      () => h().ask('upload-cover'),
    ),
    command(
      'cover-link',
      t('coverFromUrl'),
      t('coverFromUrlKeywords'),
      <LinkIcon className={ICON} />,
      () => h().ask('cover-from-url'),
    ),
    command(
      'cover-generate',
      t('generateCover'),
      t('generateCoverKeywords'),
      <SparklesIcon className={ICON} />,
      () => h().ask('generate-cover'),
    ),
  );

  // "Titelbild aus der Galerie → Lagune" (issue #335). The one the page wears
  // is marked, so the menu answers "which is it now" as well.
  const presets = DOCUMENT_COVER_PRESETS.map((preset) => ({
    ...command(
      `cover-preset-${preset}`,
      t(`coverPresets.${preset}`),
      t('coverGalleryKeywords'),
      <PaletteIcon className={ICON} />,
      () => {
        if (preset !== detail.coverPreset) h().setCoverPreset(preset);
      },
    ),
    hint: preset === detail.coverPreset ? t('current') : undefined,
  }));
  commands.push({
    id: 'page-cover-gallery',
    group: 'page',
    label: t('coverGallery'),
    placeholder: t('coverGalleryPlaceholder'),
    icon: <PaletteIcon className={ICON} />,
    keywords: keywordsOf(t('coverGalleryKeywords')),
    searchable: true,
    children: () => presets,
  });

  // "Layout ändern → Breit". The width the page has is listed as the current
  // one, so the menu answers "which is it now" as well.
  const layouts = LAYOUTS.map(({ layout, key }) => ({
    ...command(
      `layout-${layout}`,
      t(`layout${key}`),
      t('layoutKeywords'),
      <RulerIcon className={ICON} />,
      () => {
        if (layout !== detail.layout) h().setLayout(layout);
      },
    ),
    hint: layout === detail.layout ? t('current') : undefined,
  }));
  commands.push(
    {
      id: 'page-layout',
      group: 'page',
      label: t('layout'),
      placeholder: t('layoutPlaceholder'),
      icon: <RulerIcon className={ICON} />,
      keywords: keywordsOf(t('layoutKeywords')),
      searchable: true,
      children: () => layouts,
    },
    command(
      'overview',
      detail.overviewMode === 'off' ? t('overviewOn') : t('overviewOff'),
      t('overviewKeywords'),
      <LayoutDashboardIcon className={ICON} />,
      () => h().setOverview(detail.overviewMode === 'off'),
    ),
    // The rule is a field of the properties dialog, so the command opens it
    // there rather than a second editor for the same three choices.
    command('ai-rule', t('aiRule'), t('aiRuleKeywords'), <BotIcon className={ICON} />, () =>
      h().openProperties(),
    ),
    command(
      'import',
      t('importMarkdown'),
      t('importMarkdownKeywords'),
      <UploadIcon className={ICON} />,
      () => h().openImport(),
    ),
    creating(
      command(
        'create-child',
        t('createChild'),
        t('createChildKeywords'),
        <FilePlusIcon className={ICON} />,
        () => h().createChild('PAGE'),
      ),
    ),
    creating(
      command(
        'create-child-database',
        t('createChildDatabase'),
        t('createChildDatabaseKeywords'),
        <TableIcon className={ICON} />,
        () => h().createChild('COLLECTION'),
      ),
    ),
  );

  // A file lands in the text, so only where there is an editor.
  if (detail.type === 'PAGE') {
    commands.push(
      creating(
        command(
          'upload-file',
          t('uploadFile'),
          t('uploadFileKeywords'),
          <PaperclipIcon className={ICON} />,
          () => h().ask('upload-file'),
        ),
      ),
      creating(
        command(
          'import-notion',
          t('importNotion'),
          t('importNotionKeywords'),
          <FileArchiveIcon className={ICON} />,
          () => h().openNotionImport(),
        ),
      ),
    );
  }
  return commands;
}

export interface PageMenuHandlers {
  openTemplate: () => void;
  openShare: () => void;
  /** The page history (issue #235): open to readers too, it changes nothing. */
  openHistory: () => void;
  file: () => void;
  moveTo: (target: { parentId: string | null; title: string }) => void;
  /** The search over every target, the page menu's "Seite verschieben …" (issue #337). */
  openMove: () => void;
  archive: () => void;
  restore: () => void;
}

/**
 * The page's actions menu in the top bar, as commands: the dialogs it opens
 * live in `DocumentTopBar`, so that is where these are offered from.
 */
export function pageMenuCommands(
  detail: DocumentDetail,
  archived: boolean,
  handlers: React.RefObject<PageMenuHandlers>,
  t: PageT,
  tree?: readonly DocumentTreeNode[],
): PaletteCommand[] {
  const h = (): PageMenuHandlers => handlers.current;
  const history = command(
    'history',
    t('history'),
    t('historyKeywords'),
    <HistoryIcon className={ICON} />,
    () => h().openHistory(),
  );
  if (archived) {
    return detail.access === 'write'
      ? [
          command(
            'restore',
            t('restore'),
            t('restoreKeywords'),
            <RotateCcwIcon className={ICON} />,
            () => h().restore(),
          ),
          history,
        ]
      : [history];
  }

  const commands: PaletteCommand[] = [history];
  // The path's last menu, by name (issue #373). Only with the tree at hand.
  const siblings = tree === undefined ? null : siblingsMenu(detail, tree, t);
  if (siblings !== null) commands.push(siblings);
  if (detail.canShare) {
    commands.push(
      command('share', t('share'), t('shareKeywords'), <Share2Icon className={ICON} />, () =>
        h().openShare(),
      ),
    );
  }
  if (detail.access !== 'write') return commands;

  commands.push(
    command(
      'template',
      t('template'),
      t('templateKeywords'),
      <LayoutTemplateIcon className={ICON} />,
      () => h().openTemplate(),
    ),
    // Asking where it belongs: the candidates are the suggestion's, the
    // choice is the reader's.
    command(
      'suggest-parent',
      t('suggestParent'),
      t('suggestParentKeywords'),
      <FolderTreeIcon className={ICON} />,
      () => h().file(),
    ),
    // A database says so (issue #330): with one of its rows open beside it,
    // "the page" could be read as the row, and this takes every row along.
    command(
      'archive',
      detail.type === 'COLLECTION' ? t('archiveDatabase') : t('archive'),
      t('archiveKeywords'),
      <TrashIcon className={ICON} />,
      () => h().archive(),
    ),
  );
  // Choosing the place yourself, by walking the tree. Only with the tree at
  // hand, which a page opened through a share does not have.
  if (tree !== undefined) commands.push(moveMenu(detail, tree, h, t));
  return commands;
}

/**
 * "Seite auf derselben Ebene öffnen → Betrieb" (issue #373): the menu behind
 * the last separator of the path, the pages beside the open one, out of the
 * sidebar's tree. Under a database the tree holds only the rows with
 * sub-pages, so the menu ends with the way to the table and its count.
 */
function siblingsMenu(
  detail: DocumentDetail,
  tree: readonly DocumentTreeNode[],
  t: PageT,
): PaletteCommand | null {
  const level = pathLevels(detail, tree).at(-1);
  if (level === null || level === undefined) return null;
  const entries: PaletteCommand[] = level.pages.map((page) => ({
    id: `page-sibling-${page.id}`,
    group: 'page',
    label: page.title.trim() === '' ? t('untitled') : page.title,
    hint: page.id === detail.id ? t('current') : undefined,
    icon: (
      <DocumentIcon icon={page.icon} iconColor={page.iconColor} type={page.type} className={ICON} />
    ),
    keywords: [],
    href: documentHref(detail.workspaceId, page.id, page.type),
  }));
  const database = level.parent;
  if (level.rowCount !== null && database !== null) {
    entries.push({
      id: `page-sibling-rows-${database.id}`,
      group: 'page',
      label: t('siblingsRows', { count: level.rowCount }),
      icon: <TableIcon className={ICON} />,
      keywords: [],
      href: documentHref(detail.workspaceId, database.id, database.type),
    });
  }
  return {
    id: 'page-siblings',
    group: 'page',
    label: t('siblings'),
    placeholder: t('siblingsPlaceholder'),
    empty: t('siblingsEmpty'),
    icon: <ListTreeIcon className={ICON} />,
    keywords: keywordsOf(t('siblingsKeywords')),
    searchable: true,
    children: () => entries,
  };
}

/**
 * "Seite verschieben → Projekte → eXocortex → Architektur" (issue #148).
 *
 * The page tree one level at a time. A page with pages under it is a menu
 * whose first choice is the page itself, so every level can be the answer;
 * typing searches the whole tree below the level shown. The page and what
 * hangs under it are left out, because a page cannot move into itself, and
 * so are databases and projects, whose children are rows and files.
 */
function moveMenu(
  detail: DocumentDetail,
  tree: readonly DocumentTreeNode[],
  h: () => PageMenuHandlers,
  t: PageT,
): PaletteCommand {
  const current = (parentId: string | null): string | undefined =>
    parentId === detail.parentId ? t('current') : undefined;
  const targets = (nodes: readonly DocumentTreeNode[]): PaletteCommand[] =>
    nodes
      .filter((node) => node.id !== detail.id && node.type === 'PAGE')
      .map((node) => {
        const title = node.title.trim() === '' ? t('untitled') : node.title;
        const icon = (
          <DocumentIcon
            icon={node.icon}
            iconColor={node.iconColor}
            type={node.type}
            className="text-muted-foreground"
          />
        );
        const here: PaletteCommand = {
          id: `page-move-to-${node.id}`,
          group: 'page',
          label: title,
          hint: current(node.id) ?? t('moveHere'),
          icon,
          keywords: [],
          run: () => {
            if (node.id !== detail.parentId) h().moveTo({ parentId: node.id, title });
          },
        };
        const below = node.children.filter(
          (child) => child.id !== detail.id && child.type === 'PAGE',
        );
        if (below.length === 0) return here;
        return {
          id: `page-move-into-${node.id}`,
          group: 'page',
          label: title,
          icon,
          keywords: [],
          children: () => [here, ...targets(node.children)],
        };
      });

  return {
    id: 'page-move',
    group: 'page',
    label: t('move'),
    placeholder: t('movePlaceholder'),
    empty: t('moveEmpty'),
    icon: <FolderInputIcon className={ICON} />,
    keywords: keywordsOf(t('moveKeywords')),
    children: () => [
      {
        id: 'page-move-search',
        group: 'page',
        label: t('moveSearch'),
        hint: t('moveSearchHint'),
        icon: <SearchIcon className={ICON} />,
        keywords: keywordsOf(t('moveSearchKeywords')),
        run: () => h().openMove(),
      },
      {
        id: 'page-move-root',
        group: 'page',
        label: t('moveRoot'),
        hint: current(null) ?? t('moveRootHint'),
        icon: <FolderInputIcon className={ICON} />,
        keywords: [],
        run: () => {
          if (detail.parentId !== null) h().moveTo({ parentId: null, title: t('moveRoot') });
        },
      },
      ...targets(tree),
    ],
  };
}

const NONE: readonly PaletteCommand[] = [];

/** Offers the body's commands while the page is open; `detail` is absent while it loads. */
export function usePageBodyCommands(
  detail: DocumentDetail | undefined,
  handlers: PageBodyHandlers,
): void {
  const t = useTranslations('shell.paletteCommands.page');
  const latest = useLatest(handlers);
  const writable = detail !== undefined && detail.archivedAt === null && detail.access === 'write';
  const commands = React.useMemo(
    () => (detail === undefined ? NONE : pageBodyCommands(detail, writable, latest, t)),
    [detail, latest, t, writable],
  );
  usePaletteContribution('page-body', commands);
}

/** Offers the actions menu's commands while the top bar is mounted. */
export function usePageMenuCommands(
  detail: DocumentDetail,
  archived: boolean,
  handlers: PageMenuHandlers,
  tree: readonly DocumentTreeNode[] | undefined,
): void {
  const t = useTranslations('shell.paletteCommands.page');
  const latest = useLatest(handlers);
  const commands = React.useMemo(
    () => pageMenuCommands(detail, archived, latest, t, tree),
    [archived, detail, latest, t, tree],
  );
  usePaletteContribution('page-menu', commands);
}
