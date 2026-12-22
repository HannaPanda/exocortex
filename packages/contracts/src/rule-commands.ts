import { CHAT_COMMANDS } from './ai-conversations';

/**
 * A rule page a person calls by name (issue #458).
 *
 * An "on demand" rule is loaded when the model thinks its situation applies.
 * Its command is the same rule asked for by hand: `/rezept Linsensuppe` loads
 * the page "Rezept" for certain. There is no setting of its own, so the name
 * is derived here, by the browser that offers it and by the server that
 * resolves it alike.
 */
export interface RuleCommand {
  /** Without the slash. */
  name: string;
  documentId: string;
  title: string;
}

const MAX_NAME_LENGTH = 40;

/** Words the chat or a messenger reads as its own command before any rule. */
const RESERVED: ReadonlySet<string> = new Set([
  ...CHAT_COMMANDS.map((command) => command.name),
  'start',
  'hilfe',
  'status',
  'cancel',
  'abbrechen',
  'neu',
]);

/** `Mein Rezept: Suppe` as `mein-rezept-suppe`; empty when no letter or digit is left. */
export function ruleCommandName(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .slice(0, MAX_NAME_LENGTH)
    .replace(/^-+|-+$/g, '');
}

/**
 * The commands of a workspace's on demand rules, in the order they are given.
 * A name already taken, by a built-in command or an earlier rule, gets the
 * next free number, so two pages of one title can both be called.
 */
export function ruleCommands(
  rules: readonly { documentId: string; title: string }[],
): RuleCommand[] {
  const taken = new Set(RESERVED);
  const out: RuleCommand[] = [];
  for (const { documentId, title } of rules) {
    const base = ruleCommandName(title);
    if (base === '') continue;
    let name = base;
    for (let next = 2; taken.has(name); next += 1) name = `${base}-${String(next)}`;
    taken.add(name);
    out.push({ name, documentId, title });
  }
  return out;
}

/** The rule a message calls: its first word is the command, alone or before a request. */
export function findRuleCommand<T extends RuleCommand>(
  message: string,
  commands: readonly T[],
): T | null {
  const word = /^\/(\S+)/.exec(message.trimStart())?.[1];
  if (word === undefined) return null;
  const name = word.normalize('NFKC').toLowerCase();
  return commands.find((command) => command.name === name) ?? null;
}
