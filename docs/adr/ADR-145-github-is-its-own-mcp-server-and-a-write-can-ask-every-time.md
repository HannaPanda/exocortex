# ADR-145: GitHub is its own MCP server, and a write can ask every time

- Status: accepted
- Date: 2026-12-22
- Issue: #210
- Builds on: ADR-086 (external MCP servers), ADR-124 (large tool sets on
  demand), ADR-141 (a refused call laid before the person)

## Context

The built-in AI should read repositories, commits, pull requests and issues,
and write issues. The issue asked to test GitHub's own MCP server against the
existing client before building anything, and not to build a second connector
platform.

## What was found

Checked on 2026-12-22 against `github/github-mcp-server` v2.4.1 (its
documentation and the recorded tool definitions) and the hosted endpoint
`https://api.githubcopilot.com/mcp/`, without an account:

- The endpoint speaks Streamable HTTP over https and takes a personal access
  token as a bearer credential. That is what the client of ADR-086 speaks.
- The default toolset has 46 tools (repositories, issues, pull requests,
  users, context): under the limit of 64 per server. Every name fits the 64
  characters of a function name (the longest needs 56), and every definition
  is far below 16 KB (the largest has 4 KB).
- Together the definitions are about 146,000 characters, so ADR-124 applies:
  the prompt names them, and a run opens what it needs.
- Files are read by path and ref, answers name commits, lists have pages, and
  reading and writing are separate tools.
- `issue_write` creates and updates in one tool. GitHub offers no condition
  for an update, so nobody can promise that an issue was not changed in
  between.

A native adapter would repeat all of this, and with it GitHub's paging, limits
and errors, for no capability this server lacks.

## Decision

1. **GitHub is an ordinary external MCP server.** The form fills in name, key
   and address and says which token to make. There is no GitHub code beside
   that, no GitHub setting and no GitHub table.
2. **Which repositories are reachable is decided at GitHub**, by a
   fine-grained token for selected repositories. That is the one place where
   the limit cannot be talked round. A second list of names here was
   considered and left out: a search query names repositories in free text,
   an issue names its parent in another repository, and a list that misses
   such ways looks like a guarantee it is not. Public repositories stay
   readable for any token.
3. **A fourth access level, `ask`.** A tool set to it writes, and a person
   decides about every single call. The loop freezes the call as the model
   sent it and lays it before the person through ADR-141: every value whole,
   once, a day, in the browser or on Telegram. An approved call goes past
   every other check again. It applies whatever the foreign-text policy says,
   because it answers a different question: not "was the run influenced" but
   "may this leave the workspace". A public issue cannot be called back.
4. **Where nobody can be asked, nothing goes out** (`call_needs_person`): a run
   without a chat or a work item, work requested by an agent account or by
   somebody other than the person the run acts for, an eval replay, a call too
   long to be shown whole. A workflow's work asks the person it acts for.
5. **`ask` is tighter than `write`, never looser.** It is offered only where a
   write would be, a run that started before the switch is held to it, and
   applying the suggested access levels leaves it alone.

## Consequences

- Reading GitHub closes writing for the rest of the run, like every foreign
  text (ADR-030). An analysis that ends in an issue therefore always ends at
  the person, whichever level the tool has.
- The approval card shows the values, not a comparison with the issue as it
  stands. Whoever approves an update decides about the whole new text.
- The run inspector records server, tool, duration and outcome. Repository and
  issue numbers stand in the call itself, in the chat.
- Rate limits are GitHub's: a refused call comes back as an answer, and the
  loop's own limits end a run that keeps trying.
- The token is one per workspace and server, not per person. Whoever may use
  the workspace's AI uses that token.

## Alternatives

- **A native adapter** over GitHub's REST API: rejected above.
- **The server in a container of ours**: it would need stdio or a private
  address, both of which ADR-086 leaves out, for the same tools.
- **A GitHub App** with installation tokens: finer and not tied to a person,
  but it needs a key per deployment and a token renewed every hour. It is worth
  it once several workspaces connect several accounts.
