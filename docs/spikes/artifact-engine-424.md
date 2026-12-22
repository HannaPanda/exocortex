# Spike #424: diagrams, calculators and simulations an agent can make

Measured on 2026-12-22 outside the repository, with invented tasks only.
Nothing of it entered `apps/` or `packages/`. The decision is ADR-149.

**Decision in short.** Mermaid for static diagrams, `json-render` as the
renderer of interactive ones with a closed catalogue of our own and the formula
language of ADR-041 for every computed value. No free JavaScript for now. MCP
Apps after #444.

## Candidates

| Candidate                        | Version         | Licence           | Browser cost (gzip)     | Result                                                                |
| -------------------------------- | --------------- | ----------------- | ----------------------- | --------------------------------------------------------------------- |
| `@json-render/core` + `/react`   | 0.24.0          | Apache-2.0        | 24 KB with `zod` shared | chosen for slice 2                                                    |
| `@a2ui/react`                    | 0.17.2          | Apache-2.0        | 169 KB                  | basic catalogue has no arithmetic and no drawing                      |
| `mermaid`                        | 13.0.0          | MIT               | 917 KB, all chunks      | chosen for slice 1, loaded only where a diagram is                    |
| `vega` + `lite` + `embed`        | 6.4 / 6.5 / 8.0 | BSD-3-Clause      | 302 KB                  | bundle contains `Function` constructors; our CSP has no `unsafe-eval` |
| `echarts` (bar, line, SVG)       | 6.1.0           | Apache-2.0        | 184 KB                  | possible later for charts                                             |
| `three`                          | 0.188.0         | MIT               | not measured            | needs free code, slice 3                                              |
| `@codesandbox/sandpack-react`    | 2.20.0          | Apache-2.0        | not measured            | last changed April 2025; a code playground, not a figure              |
| `dompurify`                      | 3.5.2           | MPL-2.0 or Apache | 13 KB                   | only if foreign SVG is ever accepted                                  |
| `ai` / `@ai-sdk/react`           | 7.1 / 4.0       | Apache-2.0        | not measured            | brings an MCP Apps host renderer; ours is a loop of its own           |
| `@modelcontextprotocol/ext-apps` | 2.2.0           | MIT               | not measured            | slice 4; needs the 2.x MCP packages, we have SDK 1.32                 |

Sizes are one minified bundle per candidate, React left out.

## The two examples

A neuron (three switches, a threshold, three edges, a sum) and a stepped
process were written as `json-render` definitions of 2,075 and 504 characters
and driven in jsdom. Edge width, activation, circle size and the sum followed
the controls, a second instance on the same page stayed as it was, and no
network call was made. The process moves through a `Player` element that writes
a step number into the state, so a movement needs no code in the definition.

## Hostile definitions

| Definition                     | What `json-render` does           | What we have to do      |
| ------------------------------ | --------------------------------- | ----------------------- |
| unknown element, also `iframe` | draws the fallback                | refuse when written     |
| HTML in a text                 | escaped                           | nothing                 |
| element that contains itself   | runs out of memory                | refuse: must be a tree  |
| 15 elements, each used twice   | 3 seconds, 16,384 copies          | same check, and a limit |
| `__proto__` as a state name    | readable, global object untouched | closed form for names   |
| unknown function               | shows `undefined`                 | refuse when written     |

So the library is a renderer and not a boundary. The check comes before it, in
the API and again in the browser.

## Can the default model write it?

DeepSeek V4.1 Flash through OpenRouter, reasoning off, temperature 0.3, one
call without a repair round, each answer rendered and operated by the harness.

| Computed values written as                    | Neuron | Interest calculator |
| --------------------------------------------- | ------ | ------------------- |
| nested `$math`, `$cond`, `$template`          | 0 of 3 | 0 of 3              |
| formula text (`if(prop("a"), 4, 1)`, ADR-041) | 3 of 3 | 3 of 3              |

450 to 850 output tokens and 1.3 to 4.3 seconds each; twelve calls, half a
cent. The nested form failed by reading state names nothing ever computes.

## What this does not show

- Twelve calls, two tasks, one model. The nested form was described by a prompt
  of ours, not by the library's generated one.
- The formulas were resolved before the renderer by a small interpreter of the
  harness. Slice 2 needs an evaluator in the product, held against the SQL half.
- jsdom, not a browser: no measurement of layout, phones or frame rate.
- **No external MCP host was tried.** The extension's packages need the 2.x
  protocol packages, which is #444. That part of the issue stays open.
