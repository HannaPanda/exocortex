import { z } from 'zod';

import { domainLabel, OPENABLE_DOMAINS, withCompanionDomains } from '../domains.js';
import { type AnyToolDefinition, defineTool, TOOL_DOMAINS } from '../tool.js';

/**
 * The way back into the rest of the catalogue (issue #121).
 *
 * The built-in loop is offered the tools of a few domains, chosen from the
 * words of the task. That is a guess, and a guess needs a correction that
 * costs one call rather than a failed run: this names every domain that
 * exists, and opens the one that was missed. The tools of that domain are in
 * the next turn's request.
 *
 * It exists only on the `ai` surface. An MCP client is handed the whole
 * catalogue at the handshake and has nothing to open, so offering it there
 * would be a tool whose honest answer is "this does not apply to you".
 *
 * Built from the catalogue rather than importing it, so `catalog.ts` can
 * assemble this last without the two files importing each other.
 */

/** Characters of a tool's description the listing carries. The schema follows next turn. */
const MAX_DESCRIPTION_CHARS = 220;

function shortDescription(description: string): string {
  const cut = description.slice(0, MAX_DESCRIPTION_CHARS);
  return cut.length < description.length ? `${cut}…` : cut;
}

export function createToolboxTool(catalogue: readonly AnyToolDefinition[]): AnyToolDefinition {
  const listDomains = (): string =>
    OPENABLE_DOMAINS.map((domain) => {
      const count = catalogue.filter((tool) => tool.domain === domain).length;
      return `- ${domain} (${count}): ${domainLabel(domain)}`;
    }).join('\n');

  return defineTool({
    name: 'exo_toolbox',
    description:
      'Nennt die Werkzeugbereiche dieser Installation und schaltet einen davon frei. ' +
      'Du bekommst pro Lauf nicht den ganzen Werkzeugkatalog, sondern die Bereiche, die zur ' +
      'Aufgabe passen: Navigieren, Suchen, Lesen und das Bearbeiten von Seiten sind immer dabei. ' +
      'Fehlt dir etwas (Datenbankeinträge oder den Aufbau von Datenbanken, Kalenderkonten, ' +
      'Anhänge, Projekte, Freigaben, Automationen, ' +
      'Benachrichtigungen, Verwaltung), ruf dieses Werkzeug ohne Argument auf: es listet alle ' +
      'Bereiche. Mit domain schaltest du einen frei; seine Werkzeuge stehen dir ab dem nächsten ' +
      'Schritt zur Verfügung. Das ist keine Berechtigung, sondern nur die Auswahl dessen, was ' +
      'dir angeboten wird.',
    inputSchema: z.object({
      domain: z
        .enum(TOOL_DOMAINS)
        .optional()
        .describe(
          'Bereich, der freigeschaltet werden soll. Ohne Angabe werden alle aufgezählt. ' +
            '"external" schaltet die freigegebenen Werkzeuge externer MCP-Server frei, wenn ' +
            'dein Prompt welche nennt.',
        ),
      // Issue #429: a large external server is opened tool by tool, so a run
      // carries the four tools it needs instead of 64 into every turn.
      tools: z
        .array(z.string().min(1).max(128))
        .max(64)
        .optional()
        .describe(
          'Nur mit domain "external": die Namen der externen Werkzeuge, die die Aufgabe ' +
            'braucht, wie dein Prompt sie nennt. Nur diese werden freigeschaltet.',
        ),
    }),
    surfaces: ['ai'],
    domain: 'core',
    mutating: false,
    execute(_client, input) {
      if (input.domain === undefined) {
        return Promise.resolve({
          text:
            'Werkzeugbereiche dieser Installation:\n\n' +
            `${listDomains()}\n\n` +
            'Ruf exo_toolbox mit domain auf, um einen davon freizuschalten.',
          data: { domains: OPENABLE_DOMAINS },
        });
      }

      // The loop answers `external` itself, because only it knows the
      // workspace's servers (issue #393, ADR-124); this is what any other
      // caller hears.
      if (input.domain === 'external') {
        return Promise.resolve({
          text: 'Externe Werkzeuge schaltet nur ein Lauf der eingebauten KI frei.',
          data: { domain: input.domain, tools: [] },
        });
      }
      // A companion opens with its domain (issue #401), and the list says so.
      const domains = withCompanionDomains([input.domain]);
      const opened = catalogue.filter((tool) => domains.includes(tool.domain));
      const also = domains.filter((domain) => domain !== input.domain);
      const lines = opened
        .map((tool) => `- ${tool.name}: ${shortDescription(tool.description)}`)
        .join('\n');
      // Said outright (issue #391): a model asked what a tool can do quoted
      // the cut text below as if it were the whole description. The full one
      // is in the next request's tool definitions, and that is what to read.
      return Promise.resolve({
        text:
          `Bereich „${input.domain}“ ist freigeschaltet` +
          (also.length === 0 ? '' : `, zusammen mit ${also.join(', ')}`) +
          ` (${opened.length} Werkzeuge). Ab dem ` +
          `nächsten Schritt kannst du sie aufrufen:\n\n${lines}\n\n` +
          `Die Kurztexte hier sind nach ${MAX_DESCRIPTION_CHARS} Zeichen abgeschnitten. Die ` +
          'vollständige Beschreibung und das Eingabeschema jedes Werkzeugs stehen ab dem ' +
          'nächsten Schritt in deinen Werkzeugdefinitionen; lies sie dort, bevor du sagst, was ' +
          'ein Werkzeug kann oder nicht kann.',
        data: { domain: input.domain, tools: opened.map((tool) => tool.name) },
      });
    },
  });
}
