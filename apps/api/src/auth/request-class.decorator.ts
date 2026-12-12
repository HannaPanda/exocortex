import { SetMetadata } from '@nestjs/common';

/** Metadata key `@ReadsOnly()` sets; read by `TokenScopeGuard`. */
export const READS_ONLY_ROUTE = 'exocortex:readsOnlyRoute';

/** Metadata key `@CountsAsWrite()` sets; read by nobody at runtime. */
export const COUNTS_AS_WRITE_ROUTE = 'exocortex:countsAsWriteRoute';

/**
 * This POST changes nothing (issue #399): its question travels in the body,
 * or it stores no more than the hash of a ticket for a read. A token with
 * only `read` or `propose`, and a run of the built-in AI held to `read_only`
 * or `propose`, may then call it (`requestClassFor` in `@exocortex/auth`).
 *
 * Only on a route that writes nothing at all: no row, no counter, no job, no
 * model call on somebody's key, nothing that spends a browser render or hands
 * a secret to a server outside. A route that is close but not quite says so
 * with `@CountsAsWrite()` instead. The marking never lowers the admin API,
 * the credentials or a standing decision, and `scripts/check-mcp-catalog.mjs`
 * refuses it on a route a writing tool calls.
 */
export const ReadsOnly = (): MethodDecorator => SetMetadata(READS_ONLY_ROUTE, true);

/**
 * This POST stores nothing a person would call content, and is a write by
 * class all the same, for the reason given: it spends a model call on the
 * workspace's key, a browser render or a search outside, or hands a secret to
 * a server outside this deployment. Changes nothing at runtime, since a POST
 * is a write unless it says otherwise; it is the statement
 * `scripts/check-mcp-catalog.mjs` asks of every POST a reading tool calls, so
 * that a read-only run refused there was a decision.
 */
export const CountsAsWrite = (reason: string): MethodDecorator =>
  SetMetadata(COUNTS_AS_WRITE_ROUTE, reason);
