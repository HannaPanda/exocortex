import { type DocumentTextExtractor } from '@exocortex/ai';
import { type Settings } from '@exocortex/contracts';

import { type RunBilling } from './ai-key';

/** One engine of a PDF's chain; a paid one says whose connection its last call went over. */
export interface PdfEngine extends DocumentTextExtractor {
  paidBy?: () => RunBilling | null;
}

/** Whether the settings put the hosted reader into the chain, first or as the backup. */
export function hostedPdfWanted(settings: Settings): boolean {
  return settings['ai.pdfExtractor'] === 'openrouter' || settings['ai.pdfExtractorFallbackEnabled'];
}
