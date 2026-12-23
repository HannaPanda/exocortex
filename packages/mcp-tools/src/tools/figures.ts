import { z } from 'zod';

import { checkFigureResponseSchema, FIGURE_LIMITS } from '@exocortex/contracts';

import { FIGURE_VIEW_URI } from '../app-view.js';
import { type AnyToolDefinition, defineTool } from '../tool.js';

/**
 * Interactive figures (issue #424, ADR-149).
 *
 * There is no tool that makes one: a figure is a code block, written into an
 * answer or with the page tools. This one carries the format, which is why its
 * description is long, and answers where a definition is wrong.
 */
export const figureCheckTool: AnyToolDefinition = defineTool({
  name: 'exo_figure_check',
  description:
    'Prüft die Definition einer interaktiven Figur (Rechner, Regler, Schrittbild) und nennt die ' +
    'erste falsche Stelle. Stimmt sie, schreib genau diesen Text in einen Codeblock mit der ' +
    'Sprache figure, in deine Antwort oder auf eine Seite: dort wird er gezeichnet und ist ' +
    'bedienbar, ohne weiteren KI-Aufruf. Für unbewegte Diagramme reicht ein Codeblock mermaid.\n' +
    'Aufbau: {"root":"p","state":{"zins":3},"elements":{"p":{"type":"Panel","props":' +
    '{"title":"Zinsen"},"children":["s","t"]},"s":{"type":"Slider","props":{"label":"Zins (%)",' +
    '"min":0,"max":10,"step":0.1,"value":{"$bindState":"/zins"}}},"t":{"type":"Text","props":' +
    '{"text":{"$expr":"concat(\\"Zinsen: \\", round(prop(\\"zins\\") * 10, 2), \\" €\\")"}}}}}\n' +
    'Jedes Element hat genau ein Elternteil, root ist ein Panel. state ist flach: Zahlen, Texte, ' +
    'true/false.\n' +
    'Bausteine: Panel{title}+children; Text{text}; Slider{label,min,max,step,value}; ' +
    'Toggle{label,value}; Player{label,steps,value} (Knopf, zählt value von 0 bis steps-1 und ' +
    'wieder von vorn); Drawing{width,height}+children, darin nur Line{x1,y1,x2,y2,width,tone}, ' +
    'Circle{x,y,r,tone}, Rect{x,y,width,height,tone}, Label{x,y,text,tone} (mittig auf x,y). ' +
    'tone ist "active" oder "idle". Später gezeichnet liegt oben.\n' +
    'Berechnet wird in den Eigenschaften von Text und den Formen mit {"$expr":"Formel"}: ' +
    'prop("name") liest state; + - * / %, == != < <= > >=, and, or; if(bedingung, dann, sonst), ' +
    'not, round(x, stellen), pow(basis, exponent), floor, ceil, abs, min, max, concat, format, length, contains. ' +
    'Beide Zweige von if haben denselben Typ. Ein Schalter wird mit if(prop("an"), 0.5, 0) zur ' +
    'Zahl.',
  inputSchema: z.object({
    definition: z
      .string()
      .min(1)
      .max(FIGURE_LIMITS.source)
      .describe('Die Definition als JSON-Text, ohne Codeblock darum.'),
  }),
  surfaces: ['mcp', 'ai'],
  domain: 'figures',
  mutating: false,
  viewUri: FIGURE_VIEW_URI,
  async execute(client, input) {
    const response = await client.request({
      method: 'POST',
      path: '/api/figures/check',
      body: { definition: input.definition },
      responseSchema: checkFigureResponseSchema,
    });
    if (response.problem === null) {
      return {
        text:
          'Die Figur stimmt. Schreib jetzt genau diese Definition in einen Codeblock ```figure ' +
          'in deine Antwort, dort wird sie gezeichnet. Eine Seite nur, wenn danach gefragt wurde.',
        data: { ok: true },
      };
    }
    const { path, message } = response.problem;
    return {
      text: `So wird die Figur nicht gezeichnet. ${path === '' ? 'Der Text' : path} ${message}.`,
      isError: true,
    };
  },
});

export const FIGURE_TOOLS: readonly AnyToolDefinition[] = [figureCheckTool];
