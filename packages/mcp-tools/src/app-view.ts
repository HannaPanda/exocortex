import { readFileSync } from 'node:fs';

/**
 * MCP Apps (issue #424, ADR-154): a tool may name a view, one HTML document an
 * MCP host draws in a sandboxed frame beside the tool's answer.
 *
 * A host that knows nothing of it ignores the name and shows the text, so the
 * name is always sent. The document is the same for everybody and holds nobody's
 * data; what it draws arrives from the host as the arguments of the call.
 */
export const FIGURE_VIEW_URI = 'ui://exocortex/figure';

/** The one type of document the extension defines. */
export const APP_VIEW_MIME_TYPE = 'text/html;profile=mcp-app';

let figureView: string | null = null;

function readFigureView(): string {
  // Built by `figure-app/build.mjs`, read once per process.
  figureView ??= readFileSync(new URL('../dist/figure-app.html', import.meta.url), 'utf8');
  return figureView;
}

/** `resources/read` for a view, or `null` when the address is none. */
export function readAppView(uri: string): { contents: Record<string, unknown>[] } | null {
  if (uri !== FIGURE_VIEW_URI) return null;
  return {
    contents: [
      {
        uri,
        mimeType: APP_VIEW_MIME_TYPE,
        text: readFigureView(),
        // No `csp` and no `permissions`: the host's strictest default is right,
        // the view loads nothing and asks for nothing.
        _meta: { ui: { prefersBorder: true } },
      },
    ],
  };
}
