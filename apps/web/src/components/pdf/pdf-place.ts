'use client';

import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { type AttachmentPlace, attachmentPlaceOf } from '@exocortex/contracts';

/**
 * Opening a PDF block at a page the address names (issue #389).
 *
 * The page reads `?datei=…&pdfseite=…&treffer=…` (`attachment-place.ts` in
 * contracts) and the PDF block showing that file answers it: it scrolls itself
 * into view, opens the PDF at the page and lights up the words. The two do
 * not share a React tree, because the block's viewer is a root of its own
 * inside a Tiptap node view (`attachment-info.ts`), so the request waits here,
 * in a module-wide slot, until a block showing the file takes it. That covers
 * both orders: the address arriving before the editor has drawn the block,
 * and a new address for a page whose block is already on screen.
 *
 * A request is taken once. Scrolling away and coming back does not pull the
 * reader to the page again; a new hit (a new address) does.
 */

export interface PdfPlaceRequest extends AttachmentPlace {
  /** Tells one arrival from the next. */
  serial: number;
}

let pending: PdfPlaceRequest | null = null;
let serial = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): PdfPlaceRequest | null {
  return pending;
}

/** Asks the block showing `place.attachmentId` to open it there. */
export function requestPdfPlace(place: AttachmentPlace): PdfPlaceRequest {
  serial += 1;
  const request = { ...place, serial };
  pending = request;
  notify();
  return request;
}

/** The block has opened the request; nobody else answers it. */
export function settlePdfPlace(request: PdfPlaceRequest): void {
  if (pending?.serial !== request.serial) return;
  pending = null;
  notify();
}

/** The waiting request for this file, or `null`. */
export function usePdfPlaceRequest(attachmentId: string | null): PdfPlaceRequest | null {
  const request = React.useSyncExternalStore(subscribe, snapshot, () => null);
  if (attachmentId === null || request?.attachmentId !== attachmentId) return null;
  return request;
}

/**
 * Hands the place the page's address names to its PDF block.
 *
 * Keyed by the three parameters rather than by the whole query, so opening a
 * row beside the page (`?p=`, issue #239) does not send the reader back to
 * page 280 of a file they have long scrolled away from.
 */
export function usePdfPlaceFromAddress(): void {
  const search = useSearchParams();
  const place = attachmentPlaceOf(search);
  const key = place === null ? null : `${place.attachmentId}:${place.page}:${place.words ?? ''}`;
  const placeRef = React.useRef(place);
  React.useLayoutEffect(() => {
    placeRef.current = place;
  });
  React.useEffect(() => {
    const current = placeRef.current;
    if (key === null || current === null) return;
    const request = requestPdfPlace(current);
    // A page left before its block took the request takes it along: the file
    // may be shown on another page, which must not jump to this hit.
    return () => settlePdfPlace(request);
  }, [key]);
}

/** The attachment id out of a block's `src` (`/api/attachments/<id>/download`), or `null`. */
export function attachmentIdOfSrc(src: string): string | null {
  return /^\/api\/attachments\/([^/?#]+)\/download$/.exec(src)?.[1] ?? null;
}
