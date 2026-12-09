'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';

import { sameInstallationTarget } from '@exocortex/editor';

import { useDocumentHrefs } from '@/lib/document-href-context';
import { isPlainClick } from '@/lib/plain-click';

/**
 * An anchor for an address written somewhere as text: a link in a chat answer
 * or on a public page, the button beside a URL cell (issue #381).
 *
 * It is rendered as what it says on the server and in the browser alike, a
 * new tab without opener or referrer, so the markup never depends on where
 * it is read. Only when a plain click lands does it look at the reader's
 * origin: an address of this installation, written out in full, is a page
 * here and opens in this tab like any other page link. A modified click keeps
 * the browser's meaning, and `ExternalLinkFallback` still answers for the
 * installed app on Firefox for Android (issue #352).
 */
export function OutboundLink({
  href,
  onClick,
  ...props
}: Omit<React.ComponentProps<'a'>, 'target' | 'rel'> & { href: string }) {
  const router = useRouter();
  const { rewrite } = useDocumentHrefs();
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !isPlainClick(event)) return;
        const local = sameInstallationTarget(href, window.location.origin);
        // A file of this installation keeps its new tab, like every file link.
        if (local?.kind !== 'route') return;
        event.preventDefault();
        router.push(rewrite(local.path));
      }}
    />
  );
}
