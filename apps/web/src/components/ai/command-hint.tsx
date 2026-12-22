'use client';

import { useTranslations } from 'next-intl';

import { cn } from '@exocortex/ui';

import { type CommandCompletion, type ComposerCommand } from './command-completion';

export interface CommandHintProps {
  completion: CommandCompletion;
  activeIndex: number;
  /** Shared with the field, which names the active option by id. */
  idPrefix: string;
  onSelect: (index: number) => void;
}

const BOX =
  'absolute bottom-full left-0 z-10 mb-1 max-h-64 w-full overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-md';
const ROW = 'flex cursor-default items-center gap-2 px-2 py-1.5 text-sm';

export function commandOptionId(idPrefix: string, index: number): string {
  return `${idPrefix}-option-${String(index)}`;
}

function CommandLine({ command }: { command: ComposerCommand }) {
  return (
    <>
      <span className="shrink-0 font-mono text-xs">
        /{command.name}
        {command.argument === null ? '' : ` ${command.argument}`}
      </span>
      <span className="truncate text-xs text-muted-foreground">{command.description}</span>
    </>
  );
}

/**
 * Discovery surface for the commands, above the composer: the commands a
 * first word may become, and once one stands, the line saying what it takes
 * with the values it knows (issue #459). That line stays while the argument
 * is typed, so nobody has to remember it.
 */
export function CommandHint({ completion, activeIndex, idPrefix, onSelect }: CommandHintProps) {
  const t = useTranslations('ai.composer');
  const options =
    completion.stage === 'name'
      ? completion.commands.map((command) => ({
          key: command.name,
          body: <CommandLine command={command} />,
        }))
      : completion.values.map((value) => ({
          key: value,
          body: <span className="font-mono text-xs">{value}</span>,
        }));

  return (
    <div className={BOX} data-testid="command-hint">
      {completion.stage === 'argument' ? (
        <div className={cn(ROW, 'text-muted-foreground')} data-testid="command-hint-line">
          <CommandLine command={completion.command} />
        </div>
      ) : null}
      {options.length === 0 ? null : (
        <div
          role="listbox"
          id={`${idPrefix}-list`}
          aria-label={
            completion.stage === 'name'
              ? t('commandsLabel')
              : t('argumentsLabel', { command: completion.command.name })
          }
        >
          {options.map((option, index) => (
            <div
              key={option.key}
              id={commandOptionId(idPrefix, index)}
              role="option"
              aria-selected={index === activeIndex}
              className={cn(ROW, index === activeIndex && 'bg-accent text-accent-foreground')}
              // mousedown (not click) fires before the textarea would lose focus.
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(index);
              }}
            >
              {option.body}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
