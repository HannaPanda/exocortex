import { CalDavError, CalDavRedirectError, type DavClient } from './dav-client';
import { discoverCalendars } from './discovery';
import { type CalendarCollection } from './types';

export type MirrorableComponent = 'VEVENT' | 'VTODO';

/**
 * The collections worth mirroring.
 *
 * The scheduling inbox and outbox are dropped: they are ITIP transport, not
 * calendars, and their contents are messages about events rather than the events
 * themselves. Anything advertising neither VEVENT nor VTODO is dropped too --
 * mailbox.org's outbox advertises no component at all, and its inbox advertises
 * only VAVAILABILITY.
 */
export function mirrorableCollections(
  collections: readonly CalendarCollection[],
): { collection: CalendarCollection; component: MirrorableComponent }[] {
  const result: { collection: CalendarCollection; component: MirrorableComponent }[] = [];
  for (const collection of collections) {
    if (collection.isScheduleCollection) continue;
    // A collection advertising both gets one link per component: the rows have
    // different shapes and belong in different databases.
    if (collection.components.includes('VEVENT')) {
      result.push({ collection, component: 'VEVENT' });
    }
    if (collection.components.includes('VTODO')) {
      result.push({ collection, component: 'VTODO' });
    }
  }
  return result;
}

/** Why a connection did not work, in the terms of `calendarConnectionProblemSchema`. */
export type CalendarConnectionProblem =
  'auth' | 'address' | 'redirect' | 'unreachable' | 'not_caldav';

export type CalendarConnectionCheck =
  | {
      ok: true;
      calendars: { name: string; component: MirrorableComponent }[];
    }
  | { ok: false; problem: CalendarConnectionProblem };

/**
 * Tries a connection the way a sync would start it: the whole discovery, so
 * a person learns now rather than in five minutes that the address is the
 * login page of their provider (issue #379).
 *
 * Answers with a problem class and never with the server's words: an error
 * body can carry calendar content, and the caller shows this to a person.
 */
export async function checkCalendarConnection(dav: DavClient): Promise<CalendarConnectionCheck> {
  try {
    const collections = await discoverCalendars(dav);
    return {
      ok: true,
      calendars: mirrorableCollections(collections).map(({ collection, component }) => ({
        name: collection.displayName,
        component,
      })),
    };
  } catch (error) {
    return { ok: false, problem: connectionProblemOf(error) };
  }
}

export function connectionProblemOf(error: unknown): CalendarConnectionProblem {
  if (error instanceof CalDavRedirectError) return 'redirect';
  if (error instanceof CalDavError) {
    if (error.refusedAddress) return 'address';
    if (error.isAuthError) return 'auth';
    // No status: nothing answered (DNS, connect, TLS, timeout).
    if (error.status === null) return 'unreachable';
  }
  return 'not_caldav';
}
