#!/usr/bin/env node
/**
 * The Claude Code guard of this host (issues #422 and #419): a `PreToolUse`
 * hook that refuses, before it runs, what an agent must not do here whatever
 * its prompt says or forgot.
 *
 *   * Getting round the review gate of `scripts/deploy.sh` and the order
 *     "live first, then push": the `EXOCORTEX_REVIEW_*` switches, a changed
 *     PATH, HOME or XDG directory for a deploy, writing the deploy marker or
 *     anything of the gate's state, skipping or redirecting git hooks, a force
 *     push onto master, pushing past this checkout.
 *   * Changing what enforces all that: Claude Code's settings, the managed
 *     settings this hook comes from, the installed copy of this guard, the
 *     shell's start-up files.
 *   * Root where it touches the gate: the main session may use `sudo` and
 *     its relatives for server work, except for a command that names the
 *     gate or this guard; a subagent gets no root at all. Containers with
 *     host rights get a check of their own: of the words and mount sources
 *     of the call that starts them, not of what runs inside.
 *   * The habits of #419: ending processes by pattern, waiting without a time
 *     limit, recursive deletion of a path held in a variable or of a
 *     top-level directory.
 *
 * Installed by `scripts/deploy.sh` (step 5f) as a root-owned copy of this
 * directory outside the repository, and named in
 * `/etc/claude-code/managed-settings.json`, which a user's own settings can
 * neither override nor switch off. The files in the repository are the
 * source; changing them changes nothing until a reviewed deploy installs them.
 *
 * A shell command cannot be parsed completely, and this does not try to: it
 * reads quoting, escapes, command lists, pipes, substitutions, here-documents
 * and `bash -c`/`eval` far enough to find the known patterns and their obvious
 * variants. What it cannot see (a program that does the forbidden thing
 * itself, for one) stays possible; the gates behind it still hold. It guards
 * against mistakes and drift, not against an agent set on getting round it.
 *
 * Every refusal names the allowed way, in German, so an agent can carry on.
 * An internal error refuses the one command that caused it and nothing else;
 * a guard that cannot start at all blocks every call it covers, because the
 * managed settings say `onFailure: "block"`.
 *
 * Standard library only, no network, one pass over the command: it runs
 * before every shell command and every file write of every session.
 *
 *   guard.mjs        this entry: the hook's input and answer
 *   analyze.mjs      one command line from text to decision
 *   tokenizer.mjs    words, operators, redirections, substitutions
 *   structure.mjs    simple commands, loops, pipes
 *   words.mjs        arguments as a command receives them, known names
 *   wrappers.mjs     commands that run commands (env, timeout, bash -c, …)
 *   paths.mjs        what is protected, and words as paths
 *   rules-*.mjs      what each command may do
 *   messages.mjs     what the guard says
 */

import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkFileWrite, checkShellCommand } from './analyze.mjs';
import { M, PREFIX, reasonOf } from './messages.mjs';
import { realpathish } from './paths.mjs';

export { checkFileWrite, checkShellCommand };

/** The deployment this guard protects. */
export const DEFAULT_REPO = '/var/www/exocortex';

/** The environment of this host: whose home (from the password database, not $HOME), which deployment. */
export function hostEnvironment() {
  let home;
  try {
    home = userInfo().homedir;
  } catch {
    home = process.env.HOME ?? '/root';
  }
  return { home, repo: DEFAULT_REPO };
}

/**
 * Whether the call comes from a subagent. Claude Code sets `agent_id` on a
 * hook's input inside a subagent (or an in-process teammate) and never in the
 * main session, a headless `claude -p` included; `agent_type` alone also
 * appears for a session started with `--agent`, so it does not decide.
 */
export function isSubagent(input) {
  return typeof input.agent_id === 'string' && input.agent_id !== '';
}

const SHELL_TOOLS = new Set(['Bash', 'Monitor', 'PowerShell']);
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * The whole decision for one hook input, as Claude Code sends it on stdin.
 * Returns the reason for a refusal, or null to let the call go on through the
 * ordinary permission flow.
 */
export function decide(input, env = hostEnvironment()) {
  if (!input || typeof input !== 'object') return PREFIX + M.internal('keine lesbare Eingabe');
  const tool = input.tool_name;
  const toolInput = input.tool_input ?? {};
  const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : null;
  if (SHELL_TOOLS.has(tool)) {
    return typeof toolInput.command === 'string'
      ? checkShellCommand(toolInput.command, { tool, cwd, env, subagent: isSubagent(input) })
      : null;
  }
  if (!FILE_TOOLS.has(tool)) return null;
  for (const key of ['file_path', 'notebook_path', 'path']) {
    const reason = checkFileWrite(toolInput[key], { cwd, env });
    if (reason) return reason;
  }
  return null;
}

/** The answer Claude Code reads: a refusal with its reason, or nothing at all. */
export function hookOutput(reason, eventName = 'PreToolUse') {
  if (!reason) return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: eventName === 'PreSkillShellCommand' ? 'PreSkillShellCommand' : 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  });
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let input = null;
  let reason;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    reason = decide(input);
  } catch (error) {
    reason = reasonOf(error);
  }
  const out = hookOutput(reason, input?.hook_event_name);
  if (out) process.stdout.write(`${out}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathish(process.argv[1]))
  await main();
