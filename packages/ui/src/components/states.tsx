'use client';

import { AlertTriangleIcon, InboxIcon, Loader2Icon, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslations } from 'use-intl';

import { cn } from '../lib/utils';

import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';

/**
 * Reusable loading, empty and error states.
 *
 * Every list and panel in the application uses these, so the three states look
 * and behave the same everywhere. All copy is German; developer-facing details
 * stay out of the UI.
 */

/**
 * A loading state waits before it shows itself (issue #336). It is in the
 * layout from the first frame, so its space is held, but it stays transparent
 * for `duration-settle` and then fades in over `duration-fast`
 * (`.exocortex-loading-state` in styles.css). A load that is over sooner shows
 * nothing at all instead of a skeleton that flashes for a quarter of a second
 * and reads as a rendering fault. Reduced motion keeps the wait and drops the
 * fade, because the wait is not movement.
 */
export interface LoadingStateProps extends React.ComponentPropsWithoutRef<'div'> {
  label?: string;
  /** Renders skeleton rows instead of a spinner. */
  variant?: 'spinner' | 'skeleton';
  rows?: number;
}

export function LoadingState({
  label: ownLabel,
  variant = 'spinner',
  rows = 3,
  className,
  ...props
}: LoadingStateProps) {
  const t = useTranslations('ui.states');
  const label = ownLabel ?? t('loading');
  if (variant === 'skeleton') {
    return (
      <div
        className={cn('exocortex-loading-state flex flex-col gap-2 p-3', className)}
        role="status"
        aria-label={label}
        {...props}
      >
        {Array.from({ length: rows }, (_, index) => (
          <Skeleton key={index} className="h-6 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'exocortex-loading-state flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground',
        className,
      )}
      role="status"
      aria-live="polite"
      {...props}
    >
      <Loader2Icon className="size-4 animate-spin" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

/**
 * The one empty state (P9, decided 2026-09-24): centred, icon first, the
 * action as an outline button under the words. `children` takes the place of
 * `action` when the way out is not a plain click, such as a select that
 * chooses what a view groups by; it sits where the button would.
 */
export interface EmptyStateProps extends React.ComponentPropsWithoutRef<'div'> {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: { label: string; onClick: () => void };
}

export function EmptyState({
  title,
  description,
  icon: Icon = InboxIcon,
  action,
  className,
  children,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 px-6 py-10 text-center',
        className,
      )}
      {...props}
    >
      <Icon className="size-6 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium">{title}</p>
      {description !== undefined ? (
        <p className="max-w-sm text-xs text-muted-foreground">{description}</p>
      ) : null}
      {action !== undefined ? (
        <Button variant="outline" size="sm" className="mt-2" onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
      {children === undefined ? null : <div className="mt-2">{children}</div>}
    </div>
  );
}

export interface ErrorStateProps extends React.ComponentPropsWithoutRef<'div'> {
  title?: string;
  description?: string;
  onRetry?: () => void;
}

export function ErrorState({ title, description, onRetry, className, ...props }: ErrorStateProps) {
  const t = useTranslations('ui.states');
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 px-6 py-10 text-center',
        className,
      )}
      role="alert"
      {...props}
    >
      <AlertTriangleIcon className="size-6 text-destructive-text" aria-hidden />
      <p className="text-sm font-medium">{title ?? t('errorTitle')}</p>
      <p className="max-w-sm text-xs text-muted-foreground">
        {description ?? t('errorDescription')}
      </p>
      {onRetry !== undefined ? (
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          {t('retry')}
        </Button>
      ) : null}
    </div>
  );
}
