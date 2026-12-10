import { describe, expect, it } from 'vitest';

import { decideOutage, OUTAGE_ANNOUNCE_AFTER_MS } from './extraction-outage';

const now = new Date('2026-12-10T08:00:00.000Z');
const ago = (ms: number) => new Date(now.getTime() - ms);

describe('decideOutage (issue #384)', () => {
  it('stays quiet about a blip the first retry may still fix', () => {
    expect(
      decideOutage(
        { waiting: 2, oldestWaitingSince: ago(60_000), open: null, readSinceStart: 0 },
        now,
      ),
    ).toEqual({ action: 'none', messages: [] });
  });

  it('announces one outage for all waiting files once it lasts', () => {
    expect(
      decideOutage(
        {
          waiting: 3,
          oldestWaitingSince: ago(OUTAGE_ANNOUNCE_AFTER_MS),
          open: null,
          readSinceStart: 0,
        },
        now,
      ),
    ).toEqual({ action: 'open', messages: [{ kind: 'outage', count: 3 }] });
  });

  it('says nothing more while the announced outage goes on', () => {
    const open = { announced: true, givenUp: 0, givenUpAnnounced: 0 };
    expect(
      decideOutage(
        { waiting: 5, oldestWaitingSince: ago(3_600_000), open, readSinceStart: 0 },
        now,
      ),
    ).toEqual({ action: 'keep', messages: [] });
  });

  it('gives the all-clear with the files read once nothing waits', () => {
    const open = { announced: true, givenUp: 0, givenUpAnnounced: 0 };
    expect(
      decideOutage({ waiting: 0, oldestWaitingSince: null, open, readSinceStart: 3 }, now),
    ).toEqual({ action: 'close', messages: [{ kind: 'recovered', count: 3 }] });
  });

  it('reports files given up, and no recovery when giving up emptied the queue', () => {
    const open = { announced: true, givenUp: 2, givenUpAnnounced: 0 };
    expect(
      decideOutage({ waiting: 0, oldestWaitingSince: null, open, readSinceStart: 0 }, now),
    ).toEqual({ action: 'close', messages: [{ kind: 'givenUp', count: 2 }] });
  });
});
