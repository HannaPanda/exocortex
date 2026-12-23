# ADR-154: a figure in somebody else's chat

- Status: accepted
- Date: 2026-12-23

## Context

An interactive figure (ADR-149) is drawn on a page, in our own chat and in a
PDF. An agent in Claude or another MCP host could check a definition and then
had only its text to show. MCP Apps (`io.modelcontextprotocol/ui`, stable since
2026-01-26) lets a tool name one HTML document that the host draws in a
sandboxed frame beside the answer (issue #424, step 4).

## Decision

**One view, for the one tool that has something to draw.** `exo_figure_check`
names `ui://exocortex/figure`. The host hands the view the arguments of the
call, the view runs `checkFigure` once more and draws. There is no tool that
only shows: the check is the call an agent makes anyway.

**The view has no rights and asks for none.** It is one HTML document with its
script and style inline, so it names no address, no permission and no domain of
its own, and the host's strictest default policy holds. It calls no tool: the
tool's `visibility` is `model` alone. It holds nobody's data, being the same
file for every reader, and it writes texts as texts, never as markup.

**The boundary is the same function.** The view is bundled from
`packages/contracts`: the check, the formulas and the reading of values are the
ones the page and the PDF use. Only the drawing is its own, about 250 lines of
plain DOM. React, `json-render` and our components would make it several times
as large for ten elements.

**The name is sent to every client.** The specification suggests announcing it
only to clients that declare the extension. Our HTTP endpoint keeps no
handshake (ADR-018, ADR-150), so at `tools/list` it often cannot know, and a
client that does not know `_meta.ui` ignores it. The answer is text either way
and says that a program with MCP Apps shows the figure already.

**The view is served only where the tool is listed,** by `resources/read`, and
does not appear in `resources/list`: that list is a person's pages.

## Alternatives

- **A frame around a page of this deployment**: it needs a sign-in inside a
  foreign frame, and our own policy forbids being framed.
- **Views for other tools** (search hits, a database): each would carry a
  workspace's data into a foreign frame and need actions to be worth it. Not
  without somebody asking.
- **Mermaid as a view**: the library alone is several megabytes, and hosts with
  MCP Apps commonly draw it themselves.

## Consequences

- `@modelcontextprotocol/ext-apps` and `esbuild` are build dependencies of
  `packages/mcp-tools`; nothing of either is loaded at run time.
- A new element in `FIGURE_CATALOG` is drawn in three places: the browser's
  `interactive-figure.tsx`, the PDF's `drawings.ts` and
  `packages/mcp-tools/figure-app/view.ts`.
- `e2e/tests/mcp-figure-view.spec.ts` runs the built document in a sandboxed
  frame under the policy the specification prescribes.
