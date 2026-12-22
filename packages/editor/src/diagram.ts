/**
 * A Mermaid diagram as a picture (issue #424, ADR-149).
 *
 * The source is an ordinary code block with the language `mermaid`; this turns
 * its text into one SVG. No DOM is involved: Mermaid lays the text out with its
 * own font tables, so the same source gives the same picture everywhere.
 *
 * The SVG is meant for an `<img>`, never for `innerHTML`. A browser runs no
 * script in an image and loads nothing from it, so a link, a picture address
 * or a style a diagram's author wrote stays a drawing.
 */

/** The code block language whose text is drawn. */
export const DIAGRAM_LANGUAGE = 'mermaid';

/** A longer source is not drawn: laying it out would hold up the page. */
export const MAX_DIAGRAM_SOURCE_LENGTH = 20_000;

export function isDiagramLanguage(language: unknown): boolean {
  return typeof language === 'string' && language.trim().toLowerCase() === DIAGRAM_LANGUAGE;
}

/** The colours of a drawing, as `#rrggbb`: an image cannot read the page's tokens. */
export interface DiagramColors {
  background: string;
  node: string;
  group: string;
  border: string;
  text: string;
  line: string;
  /** What must not be missed, a critical task for one. */
  alert: string;
  /** Slices, branches and periods, in turn; `onSeries` is the text on them. */
  series: readonly string[];
  onSeries: string;
}

export interface DiagramDrawing {
  svg: string;
  width: number;
  height: number;
  /** The author's `accTitle`, or null. */
  title: string | null;
}

/** A source that is no diagram, with the line it fails at where that is known. */
export class DiagramError extends Error {
  constructor(
    readonly reason: 'invalid' | 'too_long',
    readonly line: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'DiagramError';
  }
}

function themeOf(colors: DiagramColors): Record<string, string | boolean> {
  const theme: Record<string, string | boolean> = {
    darkMode: true,
    background: colors.background,
    mainBkg: colors.node,
    primaryColor: colors.node,
    primaryTextColor: colors.text,
    primaryBorderColor: colors.border,
    secondaryColor: colors.group,
    secondaryTextColor: colors.text,
    tertiaryColor: colors.group,
    tertiaryTextColor: colors.text,
    tertiaryBorderColor: colors.border,
    lineColor: colors.line,
    textColor: colors.text,
    titleColor: colors.text,
    edgeLabelBackground: colors.background,
    clusterBkg: colors.group,
    clusterBorder: colors.border,
    noteBkgColor: colors.group,
    noteTextColor: colors.text,
    noteBorderColor: colors.border,
    critBkgColor: colors.alert,
    critBorderColor: colors.alert,
    pieStrokeColor: colors.background,
    pieOuterStrokeColor: colors.border,
    pieSectionTextColor: colors.onSeries,
    pieOpacity: '1',
  };
  for (let index = 0; index < 12; index += 1) {
    const color = colors.series[index % colors.series.length] ?? colors.node;
    theme[`pie${String(index + 1)}`] = color;
    theme[`cScale${String(index)}`] = color;
    theme[`cScaleLabel${String(index)}`] = colors.onSeries;
  }
  return theme;
}

/** Gives the drawing its size and its ground, which it needs to stand alone. */
function standalone(svg: string, width: number, height: number, background: string): string {
  const end = svg.indexOf('>');
  const tag = svg
    .slice(0, end)
    .replace(/ width="[^"]*"/, '')
    .replace(/ height="[^"]*"/, '')
    .replace(/ style="[^"]*"/, '');
  return `${tag} width="${String(width)}" height="${String(height)}" style="background:${background}"${svg.slice(end)}`;
}

const ACCESSIBLE_TITLE = /^\s*accTitle\s*:\s*(.+)$/mu;

/** Draws `source`; throws a `DiagramError` for anything that is no diagram. */
export async function renderDiagram(
  source: string,
  colors: DiagramColors,
): Promise<DiagramDrawing> {
  if (source.length > MAX_DIAGRAM_SOURCE_LENGTH) {
    throw new DiagramError('too_long', null, 'The diagram source is too long to draw');
  }
  // Only a page that shows a diagram loads the library.
  const { createMermaid } = await import('mermaid');
  const mermaid = createMermaid();
  mermaid.initialize({
    securityLevel: 'strict',
    theme: 'base',
    deterministic: true,
    output: { cssVariables: false },
    themeVariables: themeOf(colors),
  });
  try {
    const { svg, width, height } = await mermaid.render('diagram', source);
    return {
      svg: standalone(svg, width, height, colors.background),
      width,
      height,
      title: ACCESSIBLE_TITLE.exec(source)?.[1]?.trim() ?? null,
    };
  } catch (error) {
    const { line, shortMessage, message } = error as {
      line?: unknown;
      shortMessage?: unknown;
      message?: unknown;
    };
    throw new DiagramError(
      'invalid',
      typeof line === 'number' ? line : null,
      String(shortMessage ?? message ?? error).split('\n')[0] ?? '',
    );
  }
}
