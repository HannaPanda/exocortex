import { type LinkTarget } from '@exocortex/editor';

/** Where the reader is, and how this reader opens a page (`useDocumentHrefs`). */
export interface LinkAddressContext {
  /** `window.location.origin`. */
  origin: string;
  /** `window.location.pathname`: a section link is a place on the open page. */
  pathname: string;
  /** The page's path for this reader: the workspace address, or `/geteilt/<id>` (#327). */
  pageHref: (documentId: string) => string;
}

/**
 * What "Kopieren" in a link's menu puts on the clipboard (issue #293): the
 * address somebody can paste anywhere and land at the same target.
 *
 * An external or mail address is copied as it is written. A path inside the
 * application, an attachment and a section of the open page become absolute,
 * because a bare `/arbeitsbereich/…` or `#abc` means nothing in a mail. A page
 * reference becomes the address of the page it means; pasted back into a page,
 * that address turns into the same reference again (#276). A reference whose
 * page is not known (no identity, and the lookup did not find exactly one)
 * is copied as `[[Titel]]`, the way it is written.
 *
 * `documentId` for a `wiki` target is the identity the mark carries, or the
 * single page a lookup found; `null` when neither exists.
 */
export function linkAddressFor(
  target: LinkTarget,
  context: LinkAddressContext,
  documentId: string | null = null,
): string | null {
  switch (target.kind) {
    case 'external':
    case 'mailto':
      return target.url;
    case 'route':
    case 'attachment':
      return `${context.origin}${target.path}`;
    case 'anchor':
      return `${context.origin}${context.pathname}#${target.blockId}`;
    case 'wiki': {
      const id = documentId ?? target.documentId ?? null;
      if (id !== null && id.length > 0) return `${context.origin}${context.pageHref(id)}`;
      return `[[${target.title}]]`;
    }
    case 'unknown':
      return null;
  }
}
