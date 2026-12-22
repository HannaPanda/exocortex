import { z } from 'zod';

import { CODE_EXECUTION_LIMITS } from '@exocortex/contracts';

import { type AnyToolDefinition, defineTool } from '../tool.js';

export const codeExecuteInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .max(CODE_EXECUTION_LIMITS.maxCodeChars)
    .describe('Das vollständige Python-Programm. Ergebnisse mit print() ausgeben.'),
  input: z
    .string()
    .max(CODE_EXECUTION_LIMITS.maxInputChars)
    .optional()
    .describe('Daten für das Programm, lesbar über sys.stdin, z. B. CSV oder JSON.'),
});

/**
 * Python in a container of its own (issue #209, ADR-144).
 *
 * The worker's loop answers it: it holds the way to the broker, and the API
 * never runs a program (rule 6). `ai` only: an external agent brings its own
 * interpreter, on its own machine. Not mutating, because the container
 * reaches nothing: no page, no network, no file of ours.
 */
export const codeExecuteTool: AnyToolDefinition = defineTool({
  // The same as `CODE_EXECUTION_TOOL_NAME`, spelled out for the gates.
  name: 'exo_code_execute',
  description:
    'Führt ein Python-Programm aus (nur Standardbibliothek, z. B. statistics, decimal, csv, ' +
    'json, datetime) und gibt Ausgabe, Fehlerausgabe und Exitcode zurück. Nimm es, wo Zahlen ' +
    'stimmen müssen: rechnen, Daten auswerten, umrechnen, Annahmen durchspielen. Jeder Aufruf ' +
    'beginnt leer, ohne Netz, ohne Dateien und ohne Zugriff auf Seiten: gib alles im Code oder ' +
    'in input mit. Höchstens 30 Sekunden und 512 MB. Bei einem Fehler lies die Fehlerausgabe, ' +
    'berichtige das Programm und ruf es noch einmal auf. Nenn in deiner Antwort Annahmen und ' +
    'Rechenweg: ein Programm ohne Fehler beweist nicht, dass die Rechnung richtig ist.',
  inputSchema: codeExecuteInputSchema,
  surfaces: ['ai'],
  domain: 'code',
  mutating: false,
  execute() {
    // The loop answers this tool before it gets here (`tool-runner.ts`).
    return Promise.resolve({
      text: 'Nur ein Lauf der eingebauten KI kann Python ausführen.',
      isError: true,
    });
  },
});

export const CODE_TOOLS: readonly AnyToolDefinition[] = [codeExecuteTool];
