import { mergeAttributes } from '@tiptap/core';
import { Image } from '@tiptap/extension-image';
import { type Transaction } from '@tiptap/pm/state';

/**
 * A picture's size, caption and frame (issue #291).
 *
 * Three attributes on the image node, stored in the Yjs state like every other
 * attribute and edited from the image menu in the web app, from Markdown, and
 * so from every agent that writes Markdown:
 *
 * - `size`: `small`, `medium` or `large`, a share of the text column; `null`
 *   is the picture's own size, never wider than the column ("Original")
 * - `caption`: one line of plain text drawn under the picture, `null` for none
 * - `border`: a thin permanent frame that sets the picture off the page
 *
 * The caption is an attribute and not editable text inside the node: the image
 * stays an atom, so selecting, dragging and deleting it work as they did, and a
 * caption cannot grow into a second paragraph. It is searchable, though
 * (`plain-text-adapter.ts`).
 */
export const IMAGE_SIZES = ['small', 'medium', 'large'] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** How a picture is shown, resolved from whatever its attributes hold. */
export interface ImageAppearance {
  size: ImageSize | null;
  caption: string | null;
  border: boolean;
}

/**
 * A change to some of the three, as the menu and the tool send it, plus the
 * picture's text alternative (issue #368). `alt` is the stock attribute and
 * travels in Markdown inside the brackets, not in the attribute block, which
 * is why it is not part of {@link ImageAppearance}.
 */
export type ImageAppearanceChange = Partial<ImageAppearance> & { alt?: string | null };

/** The longest caption kept; a caption is a line, not a paragraph. */
export const IMAGE_CAPTION_MAX_LENGTH = 500;

/** The longest text alternative kept; a description, not an essay. */
export const IMAGE_ALT_MAX_LENGTH = 1000;

function isImageSize(value: unknown): value is ImageSize {
  return typeof value === 'string' && (IMAGE_SIZES as readonly string[]).includes(value);
}

/** A caption as it is stored: one trimmed line, or `null` for none. */
export function normalizeImageCaption(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = value.replace(/\s+/g, ' ').trim().slice(0, IMAGE_CAPTION_MAX_LENGTH);
  return line.length > 0 ? line : null;
}

/**
 * A text alternative as it is stored: one line, at most
 * {@link IMAGE_ALT_MAX_LENGTH} characters. An empty string is kept as the
 * empty string, because `alt=""` is a statement of its own: the picture only
 * decorates and a screen reader passes over it (issue #368).
 */
export function normalizeImageAlt(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, IMAGE_ALT_MAX_LENGTH);
}

/** Reads the three attributes, tolerating anything a foreign state may hold. */
export function resolveImageAppearance(
  attrs: Readonly<Record<string, unknown>> | undefined,
): ImageAppearance {
  return {
    size: isImageSize(attrs?.size) ? attrs.size : null,
    caption: normalizeImageCaption(attrs?.caption),
    border: attrs?.border === true,
  };
}

/** Writes a change onto the image at `pos` as attribute steps; `false` if none stands there. */
export function updateImageAt(
  tr: Transaction,
  pos: number,
  change: ImageAppearanceChange,
): boolean {
  const node = tr.doc.nodeAt(pos);
  if (node?.type.name !== 'image') return false;
  const next: Record<string, unknown> = {};
  if ('size' in change) next.size = isImageSize(change.size) ? change.size : null;
  if ('caption' in change) next.caption = normalizeImageCaption(change.caption);
  if ('border' in change) next.border = change.border === true;
  if ('alt' in change) next.alt = normalizeImageAlt(change.alt);
  // Attribute steps rather than `setNodeMarkup`, which replaces the node and
  // takes the node selection (and with it the image menu) away (#306).
  for (const [key, value] of Object.entries(next)) {
    if (node.attrs[key] !== value) tr.setNodeAttribute(pos, key, value);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Markdown: `![alt](src "title"){size=small border=true caption="Text"}`
// ---------------------------------------------------------------------------

/**
 * The attribute block written directly behind an image, or `''` for a picture
 * shown as it is. `key=value` pairs only, which is also Pandoc's attribute
 * syntax, so the notation reads as attributes to anybody who knows Markdown
 * extensions. A caption is always quoted; `"` and `\` in it are escaped.
 */
export function imageAttributesToMarkdown(
  attrs: Readonly<Record<string, unknown>> | undefined,
): string {
  const { size, caption, border } = resolveImageAppearance(attrs);
  const parts: string[] = [];
  if (size !== null) parts.push(`size=${size}`);
  if (border) parts.push('border=true');
  if (caption !== null) parts.push(`caption="${caption.replace(/[\\"]/g, '\\$&')}"`);
  return parts.length > 0 ? `{${parts.join(' ')}}` : '';
}

/** One `key=value` pair, the value bare or quoted with `\\` escapes. */
const ATTRIBUTE_PAIR = /[ \t]*([a-z]+)=(?:"((?:[^"\\]|\\.)*)"|([^\s"}]+))/y;
const ATTRIBUTES_CLOSE = /[ \t]*\}/y;

/**
 * Reads an attribute block starting at `start` (the `{`), or `null` when the
 * text there is not one. Unknown keys are skipped, so a block written by a
 * later version still parses; an unterminated quote or brace is not a block.
 */
export function parseImageAttributes(
  source: string,
  start: number,
  end: number = source.length,
): { change: ImageAppearanceChange; end: number } | null {
  if (source[start] !== '{') return null;
  const text = source.slice(0, end);
  const values = new Map<string, string>();
  let index = start + 1;
  for (;;) {
    ATTRIBUTES_CLOSE.lastIndex = index;
    if (ATTRIBUTES_CLOSE.test(text)) {
      index = ATTRIBUTES_CLOSE.lastIndex;
      break;
    }
    ATTRIBUTE_PAIR.lastIndex = index;
    const pair = ATTRIBUTE_PAIR.exec(text);
    if (pair === null) return null;
    const quoted = pair[2];
    values.set(
      pair[1] ?? '',
      quoted === undefined ? (pair[3] ?? '') : quoted.replace(/\\(.)/g, '$1'),
    );
    index = ATTRIBUTE_PAIR.lastIndex;
  }

  const change: ImageAppearanceChange = {};
  const size = values.get('size');
  if (size !== undefined) change.size = isImageSize(size) ? size : null;
  if (values.has('border')) change.border = values.get('border') === 'true';
  if (values.has('caption')) change.caption = normalizeImageCaption(values.get('caption'));
  return { change, end: index };
}

// ---------------------------------------------------------------------------
// The node
// ---------------------------------------------------------------------------

/** The `img` of a figure, or the element itself when it is the `img`. */
function pictureOf(element: HTMLElement): HTMLElement {
  if (element.tagName === 'IMG') return element;
  return element.querySelector('img') ?? element;
}

/** An attribute read from the picture, whichever element the rule matched. */
function fromPicture(name: string) {
  return (element: HTMLElement): string | null => pictureOf(element).getAttribute(name);
}

/** Attributes that belong on the `img` rather than on the figure around it. */
const PICTURE_ATTRIBUTES = new Set(['src', 'alt', 'title', 'width', 'height', 'data-zoomable']);

/**
 * The editor's image node: the stock Tiptap image plus size, caption and
 * frame, drawn as a `figure` holding the `img` and its `figcaption`.
 *
 * The figure is the block (it carries the block id and the selection), the
 * `img` keeps `data-zoomable`, which is what the lightbox listens for (#134).
 */
export const ExocortexImage = Image.extend({
  addAttributes() {
    return {
      src: { default: null, parseHTML: fromPicture('src') },
      alt: { default: null, parseHTML: fromPicture('alt') },
      title: { default: null, parseHTML: fromPicture('title') },
      width: { default: null, parseHTML: fromPicture('width') },
      height: { default: null, parseHTML: fromPicture('height') },
      size: {
        default: null,
        rendered: false,
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute('data-size');
          return isImageSize(value) ? value : null;
        },
      },
      caption: {
        default: null,
        rendered: false,
        parseHTML: (element: HTMLElement) =>
          normalizeImageCaption(element.querySelector('figcaption')?.textContent ?? null),
      },
      border: {
        default: false,
        rendered: false,
        parseHTML: (element: HTMLElement) => element.hasAttribute('data-border'),
      },
    };
  },

  parseHTML() {
    return [
      // Before the plain `img`, so a figure copied out of a page keeps its
      // caption and frame when it is pasted back.
      { tag: 'figure[data-image]', priority: 60 },
      { tag: 'img[src]:not([src^="data:"])' },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const merged = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes);
    const picture: Record<string, unknown> = {};
    const figure: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(merged)) {
      (PICTURE_ATTRIBUTES.has(key) ? picture : figure)[key] = value;
    }
    const { size, caption, border } = resolveImageAppearance(node.attrs);
    // A picture nobody described is drawn as decoration rather than without
    // `alt`, which would make a screen reader spell out its address (#368).
    if (typeof picture.alt !== 'string') picture.alt = '';
    figure['data-image'] = '';
    if (size !== null) figure['data-size'] = size;
    if (border) figure['data-border'] = '';
    figure.class = ['exocortex-image', typeof figure.class === 'string' ? figure.class : '']
      .join(' ')
      .trim();
    return caption === null
      ? ['figure', figure, ['img', picture]]
      : ['figure', figure, ['img', picture], ['figcaption', {}, caption]];
  },
});
