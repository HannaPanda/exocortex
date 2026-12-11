'use client';

import { type AbstractIntlMessages, type Locale, NextIntlClientProvider } from 'next-intl';
import * as React from 'react';

import { PdfView } from '@/components/pdf/pdf-view';

import {
  attachmentIdOfSrc,
  type PdfPlaceRequest,
  settlePdfPlace,
  usePdfPlaceRequest,
} from './pdf-place';

/** What a separate React root needs to speak the reader's language. */
export interface ReaderIntl {
  locale: Locale;
  messages: AbstractIntlMessages;
  timeZone: string | undefined;
}

/**
 * The PDF viewer as a page block mounts it: in a React root of its own,
 * outside every provider of the page (`attachment-info.ts`). It reads its
 * labels through `useTranslations` since issue #98, so the language is handed
 * in and provided again here; without it the viewer threw on its first render
 * and the block stayed empty.
 *
 * It also answers a search hit in its file (issue #389): the page's address
 * names the file and a page of it (`pdf-place.ts`), and the block showing that
 * file takes the request and opens the viewer there. Taken into local state at
 * once, so a second block showing the same file does not jump as well.
 */
export function PdfBlockRoot({ url, intl }: { url: string; intl: ReaderIntl }) {
  const request = usePdfPlaceRequest(attachmentIdOfSrc(url));
  const [taken, setTaken] = React.useState<PdfPlaceRequest | null>(null);
  // Kept while rendering, the way React keeps a value from an earlier render:
  // the request leaves the shared slot below, and the viewer still needs it.
  if (request !== null && request.serial !== taken?.serial) setTaken(request);
  React.useEffect(() => {
    if (request !== null) settlePdfPlace(request);
  }, [request]);

  return (
    <NextIntlClientProvider locale={intl.locale} messages={intl.messages} timeZone={intl.timeZone}>
      <PdfView url={url} openAt={taken} />
    </NextIntlClientProvider>
  );
}
