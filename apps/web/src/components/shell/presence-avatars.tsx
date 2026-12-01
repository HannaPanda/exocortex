'use client';

import { MonitorIcon, SmartphoneIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { Avatar, AvatarFallback, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { initialsOf, type PresenceUser, useDocumentSession } from './document-session';

/** Live presence of everyone editing the current page. */
export function PresenceAvatars() {
  const { state } = useDocumentSession();
  return <PresenceStack presence={state.presence} />;
}

/**
 * Who a presence entry is, in words: the name, whether it is you here or
 * you on another device, and the device type when that connection shares
 * one (issue #297).
 */
function usePresenceLabel(): (user: PresenceUser) => string {
  const t = useTranslations('shell.presenceAvatars');
  return (user) => {
    const device = user.device === null ? null : t(`device.${user.device}`);
    if (user.self) {
      return device === null
        ? t('self', { name: user.name })
        : t('selfOn', { name: user.name, device });
    }
    if (user.ownOther) {
      return device === null
        ? t('ownOther', { name: user.name })
        : t('ownOtherOn', { name: user.name, device });
    }
    return device === null ? user.name : t('otherOn', { name: user.name, device });
  };
}

/**
 * The stack itself, apart from the session it is read from, so the styleguide
 * can draw it with people who are not there.
 *
 * A connection that shares its device type carries a small monitor or phone
 * at the avatar's lower edge, the same for everybody, so the colour stays the
 * person's and the badge only says where they sit. Your own second device is
 * amber like you, and the badge is what tells the two apart.
 */
export function PresenceStack({ presence }: { presence: readonly PresenceUser[] }) {
  const t = useTranslations('shell.presenceAvatars');
  const labelOf = usePresenceLabel();
  if (presence.length === 0) return null;

  return (
    <div
      className="flex shrink-0 items-center -space-x-1.5"
      data-testid="presence-avatars"
      aria-label={t('label', { count: presence.length })}
    >
      {presence.slice(0, 5).map((user) => {
        const label = labelOf(user);
        const DeviceIcon =
          user.device === 'mobile'
            ? SmartphoneIcon
            : user.device === 'desktop'
              ? MonitorIcon
              : null;
        return (
          <Tooltip key={user.clientId}>
            <TooltipTrigger
              render={
                <span
                  role="img"
                  aria-label={label}
                  className="relative inline-flex shrink-0"
                  data-self={user.self ? 'true' : 'false'}
                  data-own-other={user.ownOther ? 'true' : 'false'}
                  data-device={user.device ?? 'none'}
                  data-testid="presence-avatar"
                >
                  <Avatar
                    className="size-6 ring-2 ring-background"
                    style={{ backgroundColor: user.color }}
                  >
                    <AvatarFallback className="bg-transparent text-nano text-presence-foreground">
                      {initialsOf(user.name)}
                    </AvatarFallback>
                  </Avatar>
                  {DeviceIcon === null ? null : (
                    <span
                      aria-hidden="true"
                      className="absolute -right-0.5 -bottom-0.5 flex size-3 items-center justify-center rounded-full bg-background text-muted-foreground ring-1 ring-border"
                    >
                      <DeviceIcon className="size-2" strokeWidth={2.5} />
                    </span>
                  )}
                </span>
              }
            />
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        );
      })}
      {presence.length > 5 ? (
        <span className="pl-3 text-xs text-muted-foreground">+{presence.length - 5}</span>
      ) : null}
    </div>
  );
}
