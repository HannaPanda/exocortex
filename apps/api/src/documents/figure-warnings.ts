import { checkFigure, isFigureLanguage } from '@exocortex/contracts';
import { type ProseMirrorDocument, type ProseMirrorNode } from '@exocortex/editor';

/**
 * What is wrong with the figures a write brought in (issue #424, ADR-149).
 *
 * The write stands, like one with a picture that cannot load: a figure that
 * is not right is still the text somebody wrote, and an import must not fail
 * over it. The browser draws nothing it has not checked itself.
 */
export function figureWarnings(document: ProseMirrorDocument): string[] {
  const warnings: string[] = [];
  const visit = (node: ProseMirrorNode): void => {
    if (node.type === 'codeBlock' && isFigureLanguage(node.attrs?.language)) {
      const checked = checkFigure((node.content ?? []).map((child) => child.text ?? '').join(''));
      if (!checked.ok) {
        const { path, message } = checked.problem;
        warnings.push(
          `Eine interaktive Figur auf dieser Seite wird nicht gezeichnet. Stelle: ` +
            `${path === '' ? 'der ganze Text' : path}. ${message}.`,
        );
      }
    }
    node.content?.forEach(visit);
  };
  document.content?.forEach(visit);
  return warnings.slice(0, 5);
}
