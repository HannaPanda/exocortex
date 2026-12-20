import { type Logger } from '@exocortex/logger';
import { type AnyToolDefinition } from '@exocortex/mcp-tools';

/**
 * A tool kept off the built-in AI's surface is a person's (ADR-070, ADR-088,
 * ADR-093, ADR-109, ADR-134, ADR-060 addendum): deciding a proposal,
 * deleting for good, handing in a password, changing a messenger link,
 * and since issue #425 an owner's or admin's say over access, accounts,
 * limits, standing automations and deleting delegated work. Leaving it out
 * of the offer is an efficiency (ADR-060); this is the authorization,
 * because a model can name a tool it was never offered.
 * The refusal for such a tool, logged; the caller asks the surface first.
 */
export function personOnlyRefusal(
  tool: AnyToolDefinition,
  logger: Logger,
  correlationId: string,
): { refusal: { text: string; isError: true; refused: true; failureCode: 'person_only' } } {
  logger.warn('Refused a tool that is not on the built-in AI surface', {
    tool: tool.name,
    correlationId,
  });
  return {
    refusal: {
      text:
        `Das Werkzeug ${tool.name} steht der eingebauten KI nicht zur Verfügung: Das tut eine ` +
        'Person selbst, im Browser oder mit ihrem eigenen Zugang. Sage in deiner Antwort, was zu ' +
        'tun wäre.',
      isError: true,
      refused: true,
      failureCode: 'person_only',
    },
  };
}
