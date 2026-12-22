'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { aiReasoningLevelSchema, CHAT_COMMANDS } from '@exocortex/contracts';

import { useAiRules } from '@/lib/api/ai-queries';

import {
  completedText,
  completionFor,
  type ComposerCommand,
  ghostText,
} from './command-completion';
import { CommandHint, commandOptionId } from './command-hint';

/** The fixed values the parser reads; everything else is the reader's own words. */
const VALUES: Readonly<Record<string, readonly string[]>> = {
  think: aiReasoningLevelSchema.options,
  vision: ['auto', 'off'],
  context: ['on', 'off'],
};

/** Every command of a chat: the built-in ones, then the workspace's rule pages (issue #458). */
function useCommands(workspaceId: string | null, wanted: boolean): readonly ComposerCommand[] {
  const t = useTranslations('ai.commands');
  const rules = useAiRules(wanted ? workspaceId : null);
  return React.useMemo(() => {
    const called = (rules.data ?? []).flatMap((rule) =>
      rule.command === null ? [] : [{ ...rule, command: rule.command }],
    );
    const names = [
      ...CHAT_COMMANDS.map((command) => command.name),
      ...called.map((rule) => rule.command),
    ];
    const builtIn = CHAT_COMMANDS.map((command): ComposerCommand => {
      const words = { new: t('titleArgument'), help: t('commandArgument') };
      return {
        name: command.name,
        argument: command.name in words ? words[command.name as 'new' | 'help'] : command.argument,
        values: command.name === 'help' ? names : (VALUES[command.name] ?? []),
        description: t(command.name),
      };
    });
    return [
      ...builtIn,
      ...called.map((rule) => ({
        name: rule.command,
        argument: t('requestArgument'),
        values: [],
        description: t('rulePage', { title: rule.title, trigger: rule.trigger ?? '' }),
      })),
    ];
  }, [rules.data, t]);
}

export interface ComposerCommands {
  /** The list above the field, or null. */
  element: React.ReactNode;
  /** The greyed-out rest behind the text, to be drawn over the field. */
  ghost: string;
  /** Handles a key while a command is typed; `true` when it was the list's. */
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  fieldProps: { 'aria-controls'?: string; 'aria-activedescendant'?: string };
}

/**
 * The commands of the chat field: the list, the greyed-out rest and their
 * keys (issue #459). Tab takes the marked entry, and so does the right arrow
 * at the end of the text while there is a grey rest to take. Enter takes a
 * command being typed; behind the command it sends, unless the reader has
 * stepped to a value with the arrows.
 */
export function useComposerCommands({
  value,
  workspaceId,
  onChange,
}: {
  value: string;
  workspaceId: string | null;
  onChange: (next: string) => void;
}): ComposerCommands {
  const idPrefix = `composer-commands-${React.useId()}`;
  const commands = useCommands(workspaceId, value.startsWith('/'));
  const [index, setIndex] = React.useState(0);
  const [stepped, setStepped] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(false);

  // Reset whenever the text changes. Adjusted during render (React's
  // documented reset-on-change pattern) instead of in an effect, so there is
  // no extra committed render with a stale index. Escape holds until the
  // field no longer begins with a command.
  const [lastValue, setLastValue] = React.useState(value);
  if (lastValue !== value) {
    setLastValue(value);
    setIndex(0);
    setStepped(false);
    if (!value.startsWith('/')) setDismissed(false);
  }

  const completion = dismissed ? null : completionFor(value, commands);
  if (completion === null) {
    return { element: null, ghost: '', onKeyDown: () => false, fieldProps: {} };
  }
  const count = completion.stage === 'name' ? completion.commands.length : completion.values.length;
  const ghost = ghostText(value, completion, index, stepped);

  const take = (chosen: number): void => {
    const next = completedText(completion, chosen);
    if (next !== null) onChange(next);
  };
  const step = (by: number): void => {
    setIndex((index + by + count) % count);
    setStepped(true);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing) return false;
    const field = event.currentTarget;
    const atEnd = field.selectionStart === value.length && field.selectionEnd === value.length;
    const handled = (): true => {
      event.preventDefault();
      return true;
    };
    if (event.key === 'Escape') {
      setDismissed(true);
      // Not the sheet around the chat as well, on a phone (#301): see
      // `use-composer-emoji.tsx` for why it takes both stops.
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      return handled();
    }
    if (count === 0) return false;
    switch (event.key) {
      case 'ArrowDown':
        step(1);
        return handled();
      case 'ArrowUp':
        step(-1);
        return handled();
      case 'ArrowRight':
        if (ghost === '' || !atEnd || event.shiftKey) return false;
        take(index);
        return handled();
      case 'Tab':
        if (event.shiftKey) return false;
        take(index);
        return handled();
      case 'Enter':
        if (event.shiftKey || (completion.stage === 'argument' && !stepped)) return false;
        take(index);
        return handled();
      default:
        return false;
    }
  };

  return {
    element: (
      <CommandHint
        completion={completion}
        activeIndex={index}
        idPrefix={idPrefix}
        onSelect={take}
      />
    ),
    ghost,
    onKeyDown,
    fieldProps:
      count === 0
        ? {}
        : {
            'aria-controls': `${idPrefix}-list`,
            'aria-activedescendant': commandOptionId(idPrefix, index),
          },
  };
}

/**
 * The grey rest, drawn over the field in the field's own type and padding:
 * the text itself takes its room invisibly, so the rest begins at the caret.
 * Decoration only -- a screen reader hears the marked option instead.
 */
export function GhostText({ typed, rest }: { typed: string; rest: string }) {
  if (rest === '') return null;
  return (
    <div
      aria-hidden
      data-testid="composer-ghost"
      className="pointer-events-none absolute inset-0 overflow-hidden border border-transparent px-3 py-2 text-base break-words whitespace-pre-wrap md:text-sm"
    >
      <span className="invisible">{typed}</span>
      <span className="text-muted-foreground">{rest}</span>
    </div>
  );
}
