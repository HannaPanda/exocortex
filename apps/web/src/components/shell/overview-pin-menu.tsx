'use client';

import { PinIcon, PinOffIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type OverviewPinTarget } from '@exocortex/contracts';
import { DropdownMenuItem } from '@exocortex/ui';

import {
  useOverviewPinFor,
  usePinToOverview,
  useUnpinFromOverview,
} from '@/lib/api/overview-pin-queries';

/**
 * Pinning a target to the start page and taking it off again (issue #432),
 * as the one action a menu item and a palette command share. The start page
 * is asked only while `enabled`, so a menu that was never opened costs
 * nothing.
 */
export function useOverviewPinToggle(
  workspaceId: string,
  target: OverviewPinTarget,
  enabled = true,
): { pinned: boolean; busy: boolean; toggle: () => void } {
  const { pin, loading } = useOverviewPinFor(workspaceId, target, enabled);
  const pinTo = usePinToOverview(workspaceId);
  const unpin = useUnpinFromOverview(workspaceId);
  const toggle = React.useCallback(() => {
    if (pin === null) pinTo.mutate({ target });
    else unpin.mutate(pin.id);
  }, [pin, pinTo, target, unpin]);
  return { pinned: pin !== null, busy: loading || pinTo.isPending || unpin.isPending, toggle };
}

/** "An Startseite anheften" or "Von Startseite lösen", in a page's or a view's menu. */
export function OverviewPinMenuItem({
  workspaceId,
  target,
  testId,
}: {
  workspaceId: string;
  target: OverviewPinTarget;
  testId: string;
}) {
  const t = useTranslations('shell.overviewPins');
  const { pinned, busy, toggle } = useOverviewPinToggle(workspaceId, target);
  return (
    <DropdownMenuItem data-testid={testId} disabled={busy} onClick={toggle}>
      {pinned ? <PinOffIcon /> : <PinIcon />} {pinned ? t('unpin') : t('pin')}
    </DropdownMenuItem>
  );
}
