# ADR-147: The memory is a resource of its own, and a person makes its credentials

- Status: accepted
- Date: 2026-12-22
- Issue: #222
- Builds on: ADR-018 (MCP over HTTP), ADR-019 (agent memory)

## Context

Home Assistant should reach the memory endpoint (`/api/mcp/memory`) from its own
MCP integration. Read in its source at 2026.11.3 and 2026.12.3:

- It cannot register itself. A person types in a client id and a secret.
- It accepts protected-resource metadata only when `resource` is exactly the
  address that was entered. This deployment named `/api/mcp` for every endpoint.
- Up to 2026.11 it sent no PKCE. Since 2026.12 it sends PKCE and the address as
  `resource`. A fixed bearer token can only come from a Home Assistant app, not
  from a person.

## Decision

1. **`/api/mcp/memory` is a second protected resource.** Its 401 names
   `/.well-known/oauth-protected-resource/api/mcp/memory`, answered by the API,
   because the plugin serves the document of one resource only.
2. **A token for it opens that endpoint and nothing else.** The memory endpoint
   also takes a token of the whole surface, so connections that exist keep
   working; every other endpoint refuses a memory token.
3. **A person makes the credentials** in Settings, Verbindungen
   (`POST /api/me/connections/memory-client`). The client is linked to the memory
   resource alone, and the authorization server issues no token for a resource a
   client is not linked to. The secret is shown once and stored as a hash.
4. **They serve only the account that made them.** Otherwise a link sent to
   somebody else would hand that person's access to the maker.
5. **PKCE stays required for everybody.** Home Assistant before 2026.12 is not
   supported, rather than an exception made for it.
6. **The consent page says what this client may do**: read what the person can
   read, write to the memory only. `recall` and `fetch` reach every workspace the
   person is a member of, and that is said where the credentials are made too.

## Alternatives

- **A client without PKCE.** It was needed for 2026.11 and is not any more.
- **The plugin's own endpoint for creating a client.** It links every client to
  the whole MCP resource as well.
- **Limiting what the connection reads** to the memory workspace. The issue asks
  for stored knowledge, and that lies in the curated workspaces. A connection
  that should read less signs in as an account that is a member of less.

## Consequences

- A client that registers itself is linked to both resources. One registered
  before that was linked by migration
  `20270124010000_link_clients_to_the_memory_resource`; without the link, a client
  that reads the memory endpoint's own metadata after its token expired would have
  been refused until somebody added it again.
- Creating the credentials is not an MCP tool, like the rest of
  `/api/me/connections`: a client must not manage its own authorization.
