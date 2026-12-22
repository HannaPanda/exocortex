/**
 * What the chat field offers while a command is typed (issue #459), worked
 * out from the text alone: the commands a first word may become, then the
 * values its argument may take, and the greyed-out rest of the likeliest one.
 */

export interface ComposerCommand {
  /** Without the slash. */
  name: string;
  /** How its argument is written out, in the reader's language; null for none. */
  argument: string | null;
  /** The values an argument can take, where they are a fixed set. */
  values: readonly string[];
  description: string;
}

export type CommandCompletion =
  | { stage: 'name'; commands: ComposerCommand[] }
  | { stage: 'argument'; command: ComposerCommand; values: string[]; typed: string };

/** Null while no command is being typed. */
export function completionFor(
  text: string,
  commands: readonly ComposerCommand[],
): CommandCompletion | null {
  const match = /^\/(\S*)(\s+)?([\s\S]*)$/.exec(text);
  if (match === null) return null;
  const word = (match[1] ?? '').normalize('NFKC').toLowerCase();
  if (match[2] === undefined) {
    const found = commands.filter((command) => command.name.startsWith(word));
    return found.length === 0 ? null : { stage: 'name', commands: found };
  }
  const command = commands.find((entry) => entry.name === word);
  if (command === undefined) return null;
  const typed = match[3] ?? '';
  // A finished value is no longer a choice, and neither is a second word.
  const values = command.values.filter(
    (value) => value !== typed.toLowerCase() && value.startsWith(typed.toLowerCase()),
  );
  return { stage: 'argument', command, values, typed };
}

/** The text once the entry at `index` is taken, or null when there is none. */
export function completedText(completion: CommandCompletion, index: number): string | null {
  if (completion.stage === 'name') {
    const command = completion.commands[index];
    return command === undefined ? null : `/${command.name} `;
  }
  const value = completion.values[index];
  return value === undefined ? null : `/${completion.command.name} ${value}`;
}

/**
 * The rest to show in grey behind what is typed. Nothing behind a bare slash
 * or a bare space, where any entry is as likely as the next; there only one
 * the reader stepped to with the arrows is shown.
 */
export function ghostText(
  text: string,
  completion: CommandCompletion,
  index: number,
  stepped: boolean,
): string {
  const begun = completion.stage === 'name' ? text.length > 1 : completion.typed !== '';
  if (!begun && !stepped) return '';
  const target = completedText(completion, index)?.trimEnd();
  if (target === undefined || target.length <= text.length) return '';
  return target.toLowerCase().startsWith(text.toLowerCase()) ? target.slice(text.length) : '';
}
