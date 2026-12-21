import {
  type AiRunDiagnosis,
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
 * shows, then what only the model needs. The proposal is named by its tool
 * only when it is one of the ways out, and the closing line takes away the
 * way out models invent most: a confirmation in the next message, which the
 * next run of the same conversation would refuse again.
 */
export function refusalForModel(detail: MutationRefusalDetail): string {
  const lines = [renderMutationRefusal(germanInZone, detail)];
  if (detail.args.ways.includes('propose')) {
    lines.push(
      `Den Vorschlag legst du mit ${PROPOSE_TOOL_NAME} an und reichst ihn mit ` +
        'exo_changeset_submit ein.',
    );
  }
  lines.push(
    'Gib der Person genau diese Quelle und nur diese Auswege weiter und nenne, was du ' +
      'eingetragen hättest. Einen anderen Ausweg gibt es nicht: auch eine Bestätigung in dieser ' +
      'Unterhaltung hebt die Sperre nicht auf, weil der nächste Lauf dieselbe Markierung trägt.',
  );
  return lines.join('\n');
}
