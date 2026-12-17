/**
 * The lab cannot reach what it must not (issue #181, acceptance criterion 2).
 *
 * Asked from inside the application's own network namespace, where the API,
 * the worker and this suite all sit. The other half -- that the lab's
 * configuration shares no value with the deployment's, that no container
 * mounts the repository's `.env` or a production volume -- is answered on the
 * host by `scripts/host-checks.mjs`, because only the host can see both.
 */
import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';

import { expect, test } from '@playwright/test';

type Outcome = 'connected' | 'refused' | 'unreachable' | 'timeout' | 'error';

/** One TCP connection attempt. Sends nothing: a SYN is the whole question. */
function tryConnect(host: string, port: number, timeoutMs = 2_500): Promise<Outcome> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (outcome: Outcome): void => {
      socket.destroy();
      resolve(outcome);
    };
    socket.setTimeout(timeoutMs, () => done('timeout'));
    socket.once('connect', () => done('connected'));
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') done('refused');
      else if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH') done('unreachable');
      else done('error');
    });
  });
}

interface Target {
  label: string;
  host: string;
  port: number;
}

/** `label@host:port,…`, written by lab.sh from what the host can see. */
function probeTargets(): Target[] {
  const raw = process.env.LAB_PROBE_TARGETS ?? '';
  return raw
    .split(',')
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const match = /^([^@]+)@(.+):(\d+)$/.exec(entry);
      const [, label, host, port] = match ?? [];
      if (label === undefined || host === undefined || port === undefined) {
        throw new Error(`Malformed probe target: ${entry}`);
      }
      return { label, host, port: Number(port) };
    });
}

test.describe('isolation', () => {
  test('the probe works: the lab reaches its own database', async () => {
    // Without this, every "unreachable" below could be a probe that reaches
    // nothing at all.
    expect(await tryConnect('postgres', 5432)).toBe('connected');
  });

  test('the deployment and the host are not reachable from the lab', async () => {
    const targets = probeTargets();
    test.info().annotations.push({
      type: 'targets',
      description: `${targets.length} (${[...new Set(targets.map((target) => target.label))].join(', ') || 'none'})`,
    });
    expect(
      targets.length,
      'lab.sh hands over at least the host\u2019s own addresses',
    ).toBeGreaterThan(0);
    // Named by label and port only: the report is shared, the addresses are
    // the host's.
    const outcomes = await Promise.all(
      targets.map(async (target) => ({
        target,
        outcome: await tryConnect(target.host, target.port),
      })),
    );
    const connected = outcomes
      .filter(({ outcome }) => outcome === 'connected')
      .map(({ target }) => `${target.label}:${target.port}`);
    expect(connected, 'connections that must not open').toEqual([]);
  });

  test('the lab resolves no public name', async () => {
    let resolved: string | null = null;
    try {
      // A name reserved for documentation (RFC 2606): asking it costs nobody.
      resolved = (await lookup('example.com')).address;
    } catch {
      resolved = null;
    }
    expect(resolved).toBeNull();
  });

  test('the lab opens no connection to a public address', async () => {
    // A public resolver's address, connected to without a byte sent. If the
    // network were not internal, this is the SYN that would get out.
    expect(await tryConnect('1.1.1.1', 443)).not.toBe('connected');
    expect(await tryConnect('9.9.9.9', 443)).not.toBe('connected');
  });
});
