import {
  type AnyExtension,
  type Extensions,
  mergeAttributes,
  type NodeViewRenderer,
} from '@tiptap/core';
import { Blockquote } from '@tiptap/extension-blockquote';
import { Bold } from '@tiptap/extension-bold';
import { Code } from '@tiptap/extension-code';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Heading } from '@tiptap/extension-heading';
import { HorizontalRule } from '@tiptap/extension-horizontal-rule';
import { Italic } from '@tiptap/extension-italic';
import { Link } from '@tiptap/extension-link';
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Strike } from '@tiptap/extension-strike';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Text } from '@tiptap/extension-text';

import {
  type BlockCatalogEntry,
  calloutBlocks,
  coreStructureBlocks,
  imageBlocks,
  listBlocks,
  tableBlocks,
} from './block-catalog';
import { BlockDrop } from './block-drop';
import { ADDRESSABLE_BLOCK_TYPES, BlockId } from './block-id';
import {
  Breadcrumb,
  breadcrumbBlocks,
  breadcrumbMarkdownAdapter,
  breadcrumbPlainTextAdapter,
} from './breadcrumb';
import { Callout, calloutMarkdownAdapter } from './callout';
import { ExocortexCodeBlock } from './code-block';
import { CollapsibleHeading } from './collapsible-heading';
import {
  COLUMN_EXTENSIONS,
  columnBlocks,
  columnsMarkdownAdapter,
  columnsPlainTextAdapter,
} from './columns';
import {
  type DocumentMigration,
  EXOCORTEX_SCHEMA_VERSION,
  type ExocortexEditorExtension,
  type MarkdownBlockSerializer,
  type MarkdownContainerOpener,
  type MarkdownExtensionAdapter,
  type MarkdownMarkSerializer,
  type MarkdownToken,
  type MarkdownTokenHandlerContext,
  type PlainTextAdapter,
} from './contract';
import {
  DatabaseEmbed,
  databaseEmbedBlocks,
  databaseEmbedMarkdownAdapter,
  databaseEmbedPlainTextAdapter,
} from './database-embed';
import { type EditorWords } from './editor-words';
import {
  EMBED_EXTENSIONS,
  embedBlocks,
  embedMarkdownAdapter,
  embedPlainTextAdapter,
} from './embed';
import { ExocortexImage } from './image';
import { INLINE_STYLING_EXTENSIONS, inlineStylingMarkdownAdapter } from './inline-styling';
import {
  WIKI_LINK_IDENTITY_ATTRIBUTE,
  WIKI_LINK_IDENTITY_HTML_ATTRIBUTE,
  wikiLinkDocumentId,
} from './link-target';
import { ListContinuation } from './list-continuation';
import { coreMarkdownAdapter } from './markdown/core-adapter';
import { WIKI_LINK_SCHEME } from './markdown/serialize';
import {
  MATHEMATICS_EXTENSIONS,
  mathematicsBlocks,
  mathematicsMarkdownAdapter,
  mathematicsPlainTextAdapter,
} from './mathematics';
import {
  MEDIA_EXTENSIONS,
  mediaBlocks,
  mediaMarkdownAdapter,
  mediaPlainTextAdapter,
} from './media';
import { type MediaInfoResolver } from './media-info';
import { Mention, mentionMarkdownAdapter, mentionPlainTextAdapter } from './mention';
import { MoveBlock } from './move-block';
import {
  PageLink,
  pageLinkBlocks,
  pageLinkMarkdownAdapter,
  pageLinkPlainTextAdapter,
} from './page-link';
import { corePlainTextAdapter } from './plain-text-adapter';
import {
  SavedQueryEmbed,
  savedQueryEmbedBlocks,
  savedQueryEmbedMarkdownAdapter,
  savedQueryEmbedPlainTextAdapter,
} from './saved-query-embed';
import { SCHEMA_V2_MIGRATION } from './schema-v2';
import { SCHEMA_V3_MIGRATION } from './schema-v3';
import { SCHEMA_V4_MIGRATION } from './schema-v4';
import { SCHEMA_V5_MIGRATION } from './schema-v5';
import { SCHEMA_V6_MIGRATION } from './schema-v6';
import { SCHEMA_V7_MIGRATION } from './schema-v7';
import { SCHEMA_V8_MIGRATION } from './schema-v8';
import { ScopedSelectAll } from './scoped-select-all';
import { ShiftArrowSelection } from './shift-arrow-selection';
import { TABLE_CELL_CONTENT, TableCellBlocks } from './table-cell-blocks';
import {
  TableOfContents,
  tableOfContentsBlocks,
  tableOfContentsMarkdownAdapter,
  tableOfContentsPlainTextAdapter,
} from './table-of-contents';
import {
  TOGGLE_EXTENSIONS,
  toggleBlocks,
  toggleButtonRenderer,
  toggleMarkdownAdapter,
  togglePlainTextAdapter,
} from './toggle';
import { TrailingParagraph } from './trailing-paragraph';
import {
  Transclusion,
  transclusionBlocks,
  transclusionMarkdownAdapter,
  transclusionPlainTextAdapter,
} from './transclusion';

/**
 * The canonical extension registry.
 *
 * Everything schema-relevant lives here. React components consume
 * `buildEditorExtensions()`; they must never add nodes or marks of their own
 * (see docs/editor-extensions.md).
 */
export const EXOCORTEX_EDITOR_EXTENSIONS: readonly ExocortexEditorExtension[] = [
  {
    name: 'core-structure',
    schemaVersion: 1,
    extensions: [
      Document,
      Paragraph,
      Text,
      Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
      HardBreak,
      HorizontalRule,
      Blockquote,
      ExocortexCodeBlock,
    ],
    markdown: coreMarkdownAdapter,
    plainText: corePlainTextAdapter,
    migrations: [SCHEMA_V2_MIGRATION, SCHEMA_V3_MIGRATION],
    blocks: coreStructureBlocks,
  },
  {
    name: 'core-marks',
    schemaVersion: 5,
    extensions: [
      Bold,
      Italic,
      Strike,
      Code.extend({
        /**
         * Inline code without `Strg+E` (issue #81).
         *
         * The application binds `Strg+E` to quick capture, and a keystroke
         * cannot belong to both: the editor's keymap runs first, so the
         * capture dialog opened *and* the selection became code. Capture keeps
         * the key because it is the shortcut for interrupting yourself, and
         * being inside the editor is when that happens. Inline code keeps the
         * selection toolbar and the backtick input rule, which is how it is
         * reached anyway.
         */
        addKeyboardShortcuts() {
          return {};
        },
      }),
      Link.extend({
        /**
         * The identity next to the address (issue #24).
         *
         * `[[Titel]]` in running text used to carry nothing but the title, so
         * renaming a page silently broke every mention of it in prose — the
         * exact problem `pageLink` was fixed for in issue #14, left standing
         * for the notation people actually use. The attribute is optional and
         * empty for every other kind of link; the address stays a title, so
         * an exported file still contains no internal identifiers.
         */
        addAttributes() {
          return {
            ...this.parent?.(),
            [WIKI_LINK_IDENTITY_ATTRIBUTE]: {
              default: null,
              parseHTML: (element: HTMLElement) =>
                element.getAttribute(WIKI_LINK_IDENTITY_HTML_ATTRIBUTE),
              renderHTML: (attributes: Record<string, unknown>) => {
                const documentId = wikiLinkDocumentId(attributes);
                return documentId === null
                  ? {}
                  : { [WIKI_LINK_IDENTITY_HTML_ATTRIBUTE]: documentId };
              },
            },
          };
        },

        renderHTML({ HTMLAttributes }) {
          const href = typeof HTMLAttributes.href === 'string' ? HTMLAttributes.href : '';
          const internal =
            href.toLowerCase().startsWith(WIKI_LINK_SCHEME) ||
            href.startsWith('/') ||
            href.startsWith('#');
          return [
            'a',
            mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
              'data-link-kind': internal ? 'internal' : 'external',
              // An internal link stays inside the application; a new tab would be wrong.
              ...(internal ? { target: null, rel: null } : {}),
            }),
            0,
          ];
        },
      }).configure({
        openOnClick: false,
        autolink: true,
        // Wiki links use the internal `wiki:` scheme, so it must be allowed.
        protocols: ['http', 'https', 'mailto', { scheme: 'wiki', optionalSlashes: true }],
        // Stays correct for exported HTML and the non-editable state; the
        // click handler in apps/web opens with `noopener` on its own anyway.
        HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
      }),
    ],
    migrations: [SCHEMA_V5_MIGRATION],
  },
  {
    name: 'inline-styling',
    schemaVersion: 2,
    extensions: INLINE_STYLING_EXTENSIONS,
    markdown: inlineStylingMarkdownAdapter,
  },
  {
    name: 'mention',
    schemaVersion: 2,
    extensions: [Mention],
    markdown: mentionMarkdownAdapter,
    plainText: mentionPlainTextAdapter,
  },
  {
    name: 'lists',
    schemaVersion: 1,
    extensions: [BulletList, OrderedList, ListItem, TaskList, TaskItem.configure({ nested: true })],
    blocks: listBlocks,
  },
  {
    name: 'toggle',
    schemaVersion: 2,
    extensions: TOGGLE_EXTENSIONS,
    markdown: toggleMarkdownAdapter,
    plainText: togglePlainTextAdapter,
    blocks: toggleBlocks,
  },
  {
    name: 'collapsible-heading',
    schemaVersion: 2,
    extensions: [CollapsibleHeading],
  },
  {
    name: 'columns',
    schemaVersion: 2,
    extensions: COLUMN_EXTENSIONS,
    markdown: columnsMarkdownAdapter,
    plainText: columnsPlainTextAdapter,
    blocks: columnBlocks,
  },
  {
    name: 'mathematics',
    schemaVersion: 2,
    extensions: MATHEMATICS_EXTENSIONS,
    markdown: mathematicsMarkdownAdapter,
    plainText: mathematicsPlainTextAdapter,
    blocks: mathematicsBlocks,
  },
  {
    name: 'table-of-contents',
    schemaVersion: 2,
    extensions: [TableOfContents],
    markdown: tableOfContentsMarkdownAdapter,
    plainText: tableOfContentsPlainTextAdapter,
    blocks: tableOfContentsBlocks,
  },
  {
    name: 'page-link',
    // Introduced in 2, changed in 4 (the target's identity, issue #14).
    schemaVersion: 4,
    extensions: [PageLink],
    markdown: pageLinkMarkdownAdapter,
    plainText: pageLinkPlainTextAdapter,
    migrations: [SCHEMA_V4_MIGRATION],
    blocks: pageLinkBlocks,
  },
  {
    name: 'breadcrumb',
    schemaVersion: 2,
    extensions: [Breadcrumb],
    markdown: breadcrumbMarkdownAdapter,
    plainText: breadcrumbPlainTextAdapter,
    blocks: breadcrumbBlocks,
  },
  {
    name: 'database-embed',
    schemaVersion: 3,
    extensions: [DatabaseEmbed],
    markdown: databaseEmbedMarkdownAdapter,
    plainText: databaseEmbedPlainTextAdapter,
    blocks: databaseEmbedBlocks,
  },
  {
    name: 'saved-query-embed',
    schemaVersion: 5,
    extensions: [SavedQueryEmbed],
    markdown: savedQueryEmbedMarkdownAdapter,
    plainText: savedQueryEmbedPlainTextAdapter,
    blocks: savedQueryEmbedBlocks,
  },
  {
    name: 'transclusion',
    schemaVersion: 5,
    extensions: [Transclusion],
    markdown: transclusionMarkdownAdapter,
    plainText: transclusionPlainTextAdapter,
    blocks: transclusionBlocks,
  },
  {
    name: 'tables',
    // Introduced in 1, changed in 7: a cell holds no database (issue #312).
    schemaVersion: 7,
    extensions: [
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader.extend({ content: TABLE_CELL_CONTENT }),
      TableCell.extend({ content: TABLE_CELL_CONTENT }),
      TableCellBlocks,
    ],
    blocks: tableBlocks,
    migrations: [SCHEMA_V7_MIGRATION],
  },
  {
    name: 'media',
    // Introduced in 1, changed in 8: size, caption and frame (issue #291).
    schemaVersion: 8,
    // `data-zoomable` is only drawn, never stored: it is what the web app's
    // lightbox listens for (issue #134).
    extensions: [
      ExocortexImage.configure({
        inline: false,
        allowBase64: false,
        HTMLAttributes: { 'data-zoomable': '' },
      }),
    ],
    blocks: imageBlocks,
    migrations: [SCHEMA_V8_MIGRATION],
  },
  {
    name: 'media-blocks',
    schemaVersion: 2,
    extensions: MEDIA_EXTENSIONS,
    markdown: mediaMarkdownAdapter,
    plainText: mediaPlainTextAdapter,
    blocks: mediaBlocks,
  },
  {
    name: 'embed',
    schemaVersion: 2,
    extensions: EMBED_EXTENSIONS,
    markdown: embedMarkdownAdapter,
    plainText: embedPlainTextAdapter,
    blocks: embedBlocks,
  },
  {
    name: 'callout',
    // Introduced in 1, changed in 6 (symbol, heading and colour, issue #306).
    schemaVersion: 6,
    extensions: [Callout],
    markdown: calloutMarkdownAdapter,
    blocks: calloutBlocks,
    migrations: [SCHEMA_V6_MIGRATION],
  },
  {
    name: 'block-id',
    schemaVersion: 1,
    extensions: [BlockId.configure({ types: [...ADDRESSABLE_BLOCK_TYPES] })],
  },
  {
    // Behaviour only, no schema: `Strg+A` selects the code block, table cell,
    // callout or quote before the page (issue #261). It lives in the registry
    // so every editor built from it, not only the page editor, has it.
    name: 'scoped-select-all',
    schemaVersion: 1,
    extensions: [ScopedSelectAll],
  },
  {
    // Behaviour only, no schema: `Shift+Pfeil` grows a text selection across
    // images, formulas, dividers and whole tables, where the browser stops or
    // loses the anchor (issue #251). Every other press stays native.
    name: 'shift-arrow-selection',
    schemaVersion: 1,
    extensions: [ShiftArrowSelection],
  },
  {
    // Behaviour only, no schema: a dragged block lands where a line says it
    // will, at the level the pointer picks, and `Strg+Umschalt+Pfeil` moves a
    // block without a mouse (issue #243).
    name: 'block-move',
    schemaVersion: 1,
    extensions: [BlockDrop, MoveBlock],
  },
  {
    // Behaviour only, no schema: an empty line below a list, with a picture,
    // a quote or a table in between, previews the next point and `Tab`
    // continues the list (issue #240). The preview is a decoration.
    name: 'list-continuation',
    schemaVersion: 1,
    extensions: [ListContinuation],
  },
  {
    // Behaviour only, no schema: below a last block that is not an empty
    // paragraph there is a line to click into, and arrow down reaches it; the
    // paragraph is made on use, never when the page opens (issues #257, #303).
    name: 'trailing-paragraph',
    schemaVersion: 1,
    extensions: [TrailingParagraph],
  },
];

export interface BuildEditorExtensionsOptions {
  /**
   * Collaboration extensions (Yjs) are injected by the client because they need
   * a live provider. They are never part of the canonical schema registry.
   */
  additionalExtensions?: Extensions;
  /**
   * Lets the media blocks describe what is inside a file (page count, title,
   * whether OCR ran). Injected for the same reason as the collaboration
   * provider: it needs the API, and this package must not know the API.
   *
   * An option, not a requirement. Without it the blocks render as they always
   * have, which is what keeps the canonical schema in `schema.ts` and the
   * extension tests free of a network seam.
   */
  mediaInfo?: MediaInfoResolver;
  /**
   * A node view per node name, keyed the same way `mediaInfo` is applied.
   *
   * Four nodes need a React component to render what they point at -- a
   * database, a saved query, a transcluded fragment, a link to a page -- and
   * a React renderer cannot live in this package. Handing them in here rather
   * than adding `Node.extend({ addNodeView })` to `additionalExtensions` is
   * what keeps them from being registered a second time: Tiptap kept both
   * copies, warned about the duplicate names, gave the schema to the last one
   * and ran the input rules, keyboard shortcuts and ProseMirror plugins of
   * both (issue #114).
   */
  nodeViews?: Readonly<Record<string, NodeViewRenderer>>;
  /**
   * The words the hand-built node views show, in the reader's language
   * (issue #98). Without them they speak the German source, which is what a
   * server-side render and the tests see.
   */
  words?: EditorWords;
}

/** Names of the nodes built from `MEDIA_KINDS`; see `media.ts`. */
const MEDIA_NODE_NAMES = new Set(['fileAttachment', 'video', 'audio', 'pdf']);

/** Nodes and extensions whose own options carry `words`; see `editor-words.ts`. */
const WORDED_NODE_NAMES = new Set([
  ...MEDIA_NODE_NAMES,
  'breadcrumb',
  'tableOfContents',
  'embed',
  'listContinuation',
  'callout',
]);

/** Hands the reader's words to the extension that shows them, if it shows any. */
function withWords(extension: AnyExtension, words: EditorWords | undefined): AnyExtension {
  if (words === undefined) return extension;
  if (WORDED_NODE_NAMES.has(extension.name)) return extension.configure({ words });
  // Tiptap's own `Details` takes a render function, not words.
  if (extension.name === 'details') {
    return extension.configure({ renderToggleButton: toggleButtonRenderer(words.toggle) });
  }
  return extension;
}

/** Flattens the registry into the array Tiptap expects. */
export function buildEditorExtensions(options: BuildEditorExtensionsOptions = {}): Extensions {
  const mediaInfo = options.mediaInfo;
  const nodeViews = options.nodeViews ?? {};
  return [
    ...EXOCORTEX_EDITOR_EXTENSIONS.flatMap((entry) => entry.extensions).map((extension) => {
      // `configure` changes options only, never the schema, so the document
      // model stays identical whether or not a resolver was supplied.
      const configured = withWords(
        mediaInfo !== undefined && MEDIA_NODE_NAMES.has(extension.name)
          ? extension.configure({ mediaInfo })
          : extension,
        options.words,
      );
      // Same for a node view: it decides how a node is drawn, never what the
      // node is, so the canonical schema is untouched either way.
      const nodeView = nodeViews[extension.name];
      return nodeView === undefined
        ? configured
        : configured.extend({ addNodeView: () => nodeView });
    }),
    ...(options.additionalExtensions ?? []),
  ];
}

export interface MarkdownRegistry {
  blocks: Record<string, MarkdownBlockSerializer>;
  marks: Record<string, MarkdownMarkSerializer>;
  tokens: Record<
    string,
    (token: MarkdownToken, context: MarkdownTokenHandlerContext) => boolean | void
  >;
  containers: Record<string, MarkdownContainerOpener>;
}

/** Merges the Markdown adapters of every registered extension. */
export function buildMarkdownRegistry(
  extensions: readonly ExocortexEditorExtension[] = EXOCORTEX_EDITOR_EXTENSIONS,
): MarkdownRegistry {
  const registry: MarkdownRegistry = { blocks: {}, marks: {}, tokens: {}, containers: {} };
  for (const entry of extensions) {
    const adapter: MarkdownExtensionAdapter | undefined = entry.markdown;
    if (adapter === undefined) continue;
    Object.assign(registry.blocks, adapter.blocks ?? {});
    Object.assign(registry.marks, adapter.marks ?? {});
    Object.assign(registry.tokens, adapter.tokens ?? {});
    Object.assign(registry.containers, adapter.containers ?? {});
  }
  return registry;
}

/** Merges the plain-text adapters of every registered extension. */
export function buildPlainTextRegistry(
  extensions: readonly ExocortexEditorExtension[] = EXOCORTEX_EDITOR_EXTENSIONS,
): NonNullable<PlainTextAdapter['blocks']> {
  const blocks: NonNullable<PlainTextAdapter['blocks']> = {};
  for (const entry of extensions) {
    Object.assign(blocks, entry.plainText?.blocks ?? {});
  }
  return blocks;
}

/** All migrations contributed by extensions, ordered by target version. */
export function collectMigrations(
  extensions: readonly ExocortexEditorExtension[] = EXOCORTEX_EDITOR_EXTENSIONS,
): DocumentMigration[] {
  return extensions
    .flatMap((entry) => entry.migrations ?? [])
    .sort((a, b) => a.toVersion - b.toVersion);
}

/**
 * The block catalog of every registered extension, in registry order.
 *
 * One list, three consumers: the slash menu, the "turn into" menu and the block
 * action menu. A new block appears in all of them by adding a catalog entry.
 */
export function buildBlockCatalog(
  extensions: readonly ExocortexEditorExtension[] = EXOCORTEX_EDITOR_EXTENSIONS,
): BlockCatalogEntry[] {
  return extensions.flatMap((entry) => entry.blocks ?? []);
}

/** Highest schema version any registered extension declares. */
export function registrySchemaVersion(): number {
  return Math.max(
    EXOCORTEX_SCHEMA_VERSION,
    ...EXOCORTEX_EDITOR_EXTENSIONS.map((entry) => entry.schemaVersion),
  );
}
