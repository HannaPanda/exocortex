import {
  type AiRunCodeExecution,
  CODE_EXECUTION_LIMITS,
  fenceUntrustedContent,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { codeExecuteInputSchema } from '@exocortex/mcp-tools';
import { CODE_RUNTIME, SANDBOX_PROFILES, spawnSandboxed } from '@exocortex/sandbox';

import { type ToolCallOutcome } from './tool-runner';

/**
 * Python a run of the built-in AI wrote, executed in a container of its own
 * (issue #209, ADR-144).
 *
 * The loop answers `exo_code_execute` itself: the broker chooses image,
 * command, limits and the missing network (`packages/sandbox/src/policy.ts`),
 * this file only hands it the program and reads what comes back. Nothing here
 * can write a page, and nothing the program prints can give the run a right it
 * did not have.
 */
export interface CodeExecution {
  execute(input: {
    args: unknown;
    /** What the run has read from outside so far; its output is then fenced. */
    untrustedOrigins: readonly UntrustedOrigin[];
    correlationId: string;
  }): Promise<ToolCallOutcome>;
}

interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  stopped: AiRunCodeExecution['stopped'];
  durationMs: number;
}

/** Longer than the broker's own limit: this only ends a broker that stopped answering. */
const ANSWER_TIMEOUT_MS = (SANDBOX_PROFILES.code.maxSeconds + 10) * 1_000;

/** `docker run` could not start the container at all, a missing image included. */
const DOCKER_START_FAILED = 125;

/** The kernel ended the program, which in this container means its memory ran out. */
const KILLED = 137;

/**
 * Runs wait for one another here instead of being refused by the broker: two
 * at once is what the host gives this, and a run that has to wait a few
 * seconds is better off than one told to try again.
 */
class Slots {
  private free: number;
  private readonly waiting: (() => void)[] = [];

  constructor(count: number) {
    this.free = count;
  }

  async use<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next === undefined) this.free += 1;
      else next();
    }
  }
}

const slots = new Slots(SANDBOX_PROFILES.code.maxRunning);

function stoppedBy(
  exitCode: number | null,
  stopped: string | undefined,
): AiRunCodeExecution['stopped'] {
  if (stopped === 'time limit') return 'time';
  if (stopped === 'output limit') return 'output';
  if (stopped !== undefined) return 'aborted';
  return exitCode === KILLED ? 'memory' : null;
}

function runInSandbox(socketPath: string, code: string, input: string): Promise<SandboxResult> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawnSandboxed(socketPath, { profile: 'code' });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('the sandbox did not answer in time'));
    }, ANSWER_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (exitCode, end) => {
      clearTimeout(timer);
      const errors = Buffer.concat(stderr).toString('utf8');
      if (end.refused !== undefined) reject(new Error(end.refused));
      else if (exitCode === DOCKER_START_FAILED && stdout.length === 0) {
        // Without its words: a program can end the same way and write anything.
        reject(new Error('docker could not start the container'));
      } else {
        resolve({
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: errors,
          exitCode,
          stopped: stoppedBy(exitCode, end.stopped),
          durationMs: Date.now() - startedAt,
        });
      }
    });
    const program = Buffer.from(code, 'utf8');
    child.stdin.write(`${String(program.length)}\n`);
    child.stdin.write(program);
    child.stdin.end(input);
  });
}

/** The start of the output, or the end of the errors, where a traceback says what went wrong. */
function shown(text: string, maxChars: number, keep: 'start' | 'end'): string {
  if (text.length <= maxChars) return text;
  const part = keep === 'start' ? text.slice(0, maxChars) : text.slice(-maxChars);
  const note = `… gekürzt: ${String(maxChars)} von ${String(text.length)} Zeichen, ${keep === 'start' ? 'der Anfang' : 'das Ende'}. Gib weniger aus.`;
  return keep === 'start' ? `${part}\n${note}` : `${note}\n${part}`;
}

const STOPPED_WORDS: Record<NonNullable<AiRunCodeExecution['stopped']>, string> = {
  time: `nach ${String(SANDBOX_PROFILES.code.maxSeconds)} Sekunden abgebrochen, die Zeit war um`,
  output: 'abgebrochen, das Programm hat zu viel ausgegeben',
  memory: 'abgebrochen, der Speicher von 512 MB war voll',
  aborted: 'abgebrochen',
};

function renderResult(result: SandboxResult): string {
  const ending =
    result.stopped === null
      ? `Exitcode ${result.exitCode === null ? 'unbekannt' : String(result.exitCode)}`
      : STOPPED_WORDS[result.stopped];
  const seconds = (result.durationMs / 1_000).toFixed(1).replace('.', ',');
  const parts = [`${CODE_RUNTIME}, ${ending}, ${seconds} s.`];
  if (result.stdout.length > 0) {
    parts.push(
      `Ausgabe:\n${shown(result.stdout, CODE_EXECUTION_LIMITS.maxShownOutputChars, 'start')}`,
    );
  }
  if (result.stderr.length > 0) {
    parts.push(
      `Fehlerausgabe:\n${shown(result.stderr, CODE_EXECUTION_LIMITS.maxShownErrorChars, 'end')}`,
    );
  }
  if (result.stdout.length + result.stderr.length === 0) {
    parts.push('Keine Ausgabe. Gib Ergebnisse mit print() aus.');
  }
  return parts.join('\n\n');
}

function failure(text: string, failureCode: string, refused = false): ToolCallOutcome {
  return { text, isError: true, refused, failureCode };
}

/** One run's Python: its budget is counted here, because only the loop knows what a run is. */
export function createCodeExecution(input: {
  socketPath: string;
  /** `ai.codeMaxExecutionsPerRun`. */
  maxExecutions: number;
  logger: Logger;
}): CodeExecution {
  let used = 0;
  return {
    async execute({ args, untrustedOrigins, correlationId }) {
      const parsed = codeExecuteInputSchema.safeParse(args);
      if (!parsed.success) {
        const paths = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)');
        return failure(
          `Die Argumente waren ungültig (Felder: ${paths.join(', ')}).`,
          'invalid_input',
        );
      }
      if (used >= input.maxExecutions) {
        return failure(
          `Dieser Lauf hat seine ${String(input.maxExecutions)} Programmläufe verbraucht. ` +
            'Arbeite mit den Ergebnissen, die du hast.',
          'code_budget',
          true,
        );
      }
      used += 1;
      let result: SandboxResult;
      try {
        result = await slots.use(() =>
          runInSandbox(input.socketPath, parsed.data.code, parsed.data.input ?? ''),
        );
      } catch (error) {
        input.logger.warn('The code sandbox could not run a program', {
          correlationId,
          reason: error instanceof Error ? error.message : String(error),
        });
        return failure(
          'Python steht gerade nicht zur Verfügung. Sag das in deiner Antwort und nenne ' +
            'Zahlen, die du nicht berechnen konntest, nicht als berechnet.',
          'code_unavailable',
        );
      }
      const execution: AiRunCodeExecution = {
        runtime: CODE_RUNTIME,
        exitCode: result.exitCode,
        stopped: result.stopped,
        durationMs: result.durationMs,
        codeChars: parsed.data.code.length,
      };
      input.logger.info('Ran a program in the code sandbox', { correlationId, ...execution });
      const text = renderResult(result);
      // No network and no file of ours: the output holds nothing the run did
      // not put in, so it opens no new foreign source. What it put in may be
      // foreign text, and then so is what comes out.
      const origin = untrustedOrigins.at(-1);
      return {
        text:
          origin === undefined
            ? text
            : fenceUntrustedContent({ origin, label: 'exo_code_execute', text }),
        isError: result.exitCode !== 0 || result.stopped !== null,
        refused: false,
        // Kept with the stored answer, so the chat's next run reads it as what it is.
        ...(origin === undefined ? {} : { untrustedOrigin: origin }),
        execution,
      };
    },
  };
}
