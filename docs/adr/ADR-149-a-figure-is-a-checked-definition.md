# ADR-149: a figure is a checked definition, not a program

- Status: accepted; steps 1, 2 and 4 are live, step 3 waits for somebody to ask for it
- Date: 2026-12-22

## Context

Agents should make diagrams, calculators and small simulations that live in a
page or a chat, work without a further model call and can be changed later
(issue #424). The measurements are in `docs/spikes/artifact-engine-424.md`.

## Decision

**Static diagrams are Mermaid, in the code block we already have.** A code
block with the language `mermaid` shows its drawing with the source one click
away. The drawing is an `<img>` holding the SVG, never markup in the page: a
browser runs and loads nothing from an image. It needs no new node, so versions, permissions, search, export and every
page tool hold as they are. The library loads only where such a block is, in
its strict mode. A PDF made by the render job draws it too.

**Interactive figures are a definition: a tree of elements from a closed
catalogue, a flat state, and formulas.** `json-render` draws it with our own
components, so tokens, dark mode, keyboard and screen reader are ours. We do
not write a renderer, and we do not use its expression syntax: computed values
are text in the formula language of ADR-041, which the default model wrote
correctly six times out of six, against none in six for nested JSON.

**The check is ours, and it comes before the renderer.** One pure function in
`packages/contracts` refuses anything that is not a tree, unknown elements and
properties, state names outside a fixed form, formulas that do not parse, and
anything above fixed limits. The API asks it when a page is
written and through `POST /api/figures/check`, the browser before drawing. A
write with a figure that is not right stands and warns the writer: an import
must not fail over one block, and nothing unchecked is ever drawn. The renderer alone runs out of memory on an element containing itself.

**The definition lives in the page, as a code block** with the language
`figure`, beside `mermaid`, so it needs no node of its own. Its text is part of the Yjs
document, like everything else on the page (rule 5). There is no artifact table
and no second permission question. What a reader does with a slider stays in
their browser and is never written. A figure in a chat is part of the answer,
and taking it into a page copies the definition.

**Movement is an element, not a script.** A player steps or runs a number in
the state, and formulas do the rest. It stops with reduced motion and when it
leaves the screen.

**No free HTML or JavaScript.** It would need an origin of its own, and a frame
does not limit processor time. Our policy keeps `frame-src 'none'`. Opening it
is a separate decision with its own proof.

**MCP Apps come after #444.** Their packages need the 2.x protocol packages.
Until then a tool's answer describes the figure in words, which is also what a
host without that support has to get. How they came is
[ADR-154](ADR-154-a-figure-in-somebody-elses-chat.md).

## Order

1. Mermaid in the code block: page, chat, export, share link.
2. The definition: check, evaluator, catalogue, block, chat, tools.
3. More elements (bars, curves, player), by what people ask for.
4. MCP Apps, after #444.

## Alternatives

- **A2UI**: an open protocol, but its basic catalogue neither calculates nor
  draws, so we would write the same catalogue for seven times the size.
- **Vega-Lite**: strong for charts, no controls beyond them, and its bundle
  carries code generation our content policy refuses.
- **An artifact table**: revisions, permissions, trash and search a second time.

## Consequences

- `json-render` is at 0.24 and moves quickly. It stays behind one module and is
  pinned; the stored definition is our format, not theirs.
- A figure outside the catalogue cannot be made, and the refusal says so.
