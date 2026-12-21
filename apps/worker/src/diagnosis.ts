import {
  type AiRunDiagnosis,
  CALL_APPROVAL_TOOL_NAME,
  DEFAULT_LOCALE,
  type MutationRefusalDetail,
  PROPOSE_TOOL_NAME,
} from '@exocortex/contracts';
import { DEFAULT_TIME_ZONE, renderAiRunDiagnosis, renderMutationRefusal } from '@exocortex/i18n';
import { serverTranslator } from '@exocortex/i18n/catalog';

const german = serverTranslator(DEFAULT_LOCALE, 'diagnostics');

/** The times a refusal names, in the zone of the default locale's readers. */
const germanInZone = serverTranslator(DEFAULT_LOCALE, 'diagnostics', DEFAULT_TIME_ZONE);

/**
 * The German rendering the worker still writes to `AiRun.errorDetail` beside
 * the key and its arguments (issue #98, ADR-059): the text for a reader that
 * predates the columns or does not know the key. Every other reader renders
 * the key itself, in its own reader's language.
 */
export function germanDiagnosis(diagnosis: AiRunDiagnosis): string {
  return renderAiRunDiagnosis(german, diagnosis);
}

/**
 * A refused write as the model reads it (issue #428): the person's words from
 * the catalogue, so what the model passes on is what the run inspection
 * shows, then what only the model needs. The proposal and the approval of
 * the call (issue #427) are named by their tool only when they are among the
 * ways out, and the closing line takes away the way out models invent most:
 * a confirmation typed in the next message, which the next run of the same
 * conversation would refuse again. Only the approval on the card runs the
 * call, and only as it was frozen here.
 */
export function refusalForModel(detail: MutationRefusalDetail): string {
  const lines = [renderMutationRefusal(germanInZone, detail)];
  if (detail.args.ways.includes('propose')) {
    lines.push(
      `Den Vorschlag legst du mit ${PROPOSE_TOOL_NAME} an und reichst ihn mit ` +
        'exo_changeset_submit ein.',
    );
  }
  const call = detail.args.call;
  const approvable = detail.args.ways.includes('approve_call') && call !== undefined;
  if (approvable) {
    lines.push(
      `Zur Freigabe legst du ihn mit ${CALL_APPROVAL_TOOL_NAME} und call ${String(call)} vor; ` +
        'die Werte sind festgehalten, wie du sie gerade geschickt hast. Willst du andere Werte, ' +
        'ist das ein neuer Aufruf.',
    );
  }
  lines.push(
    'Gib der Person genau diese Quelle und nur diese Auswege weiter und nenne, was du ' +
      'eingetragen hättest. Einen anderen Ausweg gibt es nicht: eine Bestätigung, die die ' +
      'Person in diese Unterhaltung tippt, hebt die Sperre nicht auf, weil der nächste Lauf ' +
      'dieselbe Markierung trägt.' +
      (approvable ? ' Ausgeführt wird nur, was die Person auf der Freigabe bestätigt.' : ''),
  );
  return lines.join('\n');
}
