'use client';

import type * as React from 'react';

import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

/**
 * A round button that floats over a scrolled text and takes the reader to one
 * end of it: the chat's way back to the answer (issue #242) and a long page's
 * way to its end and back to its start (issue #292). One look for both, so a
 * reader who learned one recognises the other.
 *
 * The parent lays the buttons out in a `pointer-events-none` group, so only
 * the buttons themselves catch a click and the text around them stays usable.
 */
export function FloatingJumpButton({
  label,
  testId,
  onClick,
  className,
  children,
}: {
  label: string;
  testId: string;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="outline"
            size="icon"
            aria-label={label}
            data-testid={testId}
            onClick={onClick}
            // Floating over the text, so it is drawn like the other floating
            // controls (DESIGN.md §4): popover surface, strong outline, shadow.
            className={cn(
              'pointer-events-auto rounded-full border-border-strong bg-popover text-foreground shadow-md hover:bg-accent-solid',
              className,
            )}
          >
            {children}
          </Button>
        }
      />
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}
