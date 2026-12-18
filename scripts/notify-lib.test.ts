import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/**
 * The host's alert path (issue #211): `deploy/notify-lib.sh` waiting for a
 * message to be reported delivered, and `deploy/backup-alert.sh` falling
 * back to Hermes when it is not. Against a stand-in for the API on a port of
 * its own and a stand-in for Hermes that only writes down that it was asked,
 * so nothing here sends a message to anybody.
 */

const run = promisify(execFile);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'exo_test-token-for-the-script-test';

/** What the stand-in API answers: the POST, then each GET in turn (the last repeats). */
interface Script {
  post: { status: number; body: unknown };
  gets: { status: number; body: unknown }[];
}

interface Seen {
  method: string;
  url: string;
  authorization: string | undefined;
  body: string;
}

let server: Server;
let port: number;
let script: Script;
let seen: Seen[] = [];
let root: string;
let hermesLog: string;

function status(state: 'pending' | 'sent' | 'failed', error: string | null = null) {
  return {
    status: 200,
    body: { id: 'notice-12345678', status: state, settled: state !== 'pending', error },
  };
}

const accepted = {
  status: 201,
  body: { id: 'notice-12345678', channels: { PUSH: 1, TELEGRAM: 1 }, total: 2 },
};

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      seen.push({
        method: request.method ?? '',
        url: request.url ?? '',
        authorization: request.headers.authorization,
        body,
      });
      const gets = seen.filter((entry) => entry.method === 'GET').length;
      const answer =
        request.method === 'POST'
          ? script.post
          : (script.gets[Math.min(gets, script.gets.length) - 1] ?? { status: 404, body: {} });
      response.writeHead(answer.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function prepare(apiPort: number): void {
  root = mkdtempSync(join(tmpdir(), 'notify-lib-test-'));
  writeFileSync(
    join(root, '.env'),
    `EXOCORTEX_HOST_NOTIFY_TOKEN="${TOKEN}"\nAPI_PORT=${apiPort}\n`,
  );
  hermesLog = join(root, 'hermes.log');
  const hermes = join(root, 'hermes');
  // One line per call: the arguments with their line breaks folded.
  writeFileSync(
    hermes,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" | tr '\\n' ' ' >> '${hermesLog}'\necho >> '${hermesLog}'\necho 'Sent (test)'\n`,
  );
  chmodSync(hermes, 0o755);
  seen = [];
}

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function hermesCalls(): string[] {
  try {
    return readFileSync(hermesLog, 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** A bare environment: nothing of this process's own reaches the scripts. */
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test',
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: root,
  EXOCORTEX_NOTIFY_ROOT: root,
  EXOCORTEX_NOTIFY_POLL: '0.2',
  ...extra,
});

/** `exocortex_notify` alone, with its exit code. */
async function notify(wait: number): Promise<{ code: number; output: string }> {
  const result = await run(
    'bash',
    [
      '-c',
      `. deploy/notify-lib.sh; printf 'Zeile' | EXOCORTEX_NOTIFY_WAIT=${wait} exocortex_notify 'Titel'; echo "rc=$?"`,
    ],
    { cwd: repoRoot, env: env() },
  );
  const output = `${result.stdout}${result.stderr}`;
  const code = Number(/rc=(\d+)/.exec(result.stdout)?.[1] ?? -1);
  return { code, output };
}

/** The backup alarm in its test mode, waiting at most `wait` seconds. */
async function backupAlert(wait: number): Promise<string> {
  const result = await run('bash', ['deploy/backup-alert.sh', '--test', 'probe.service'], {
    cwd: repoRoot,
    env: env({ BACKUP_ALERT_WAIT: String(wait), BACKUP_ALERT_HERMES: join(root, 'hermes') }),
  });
  return `${result.stdout}${result.stderr}`;
}

describe('deploy/notify-lib.sh', () => {
  it('trusts the answer without waiting, and asks nothing more', async () => {
    prepare(port);
    script = { post: accepted, gets: [] };
    const { code, output } = await notify(0);
    expect(code).toBe(0);
    expect(seen.map((entry) => entry.method)).toEqual(['POST']);
    expect(JSON.parse(seen[0]!.body)).toEqual({ title: 'Titel', body: 'Zeile' });
    expect(output).not.toContain(TOKEN);
  });

  it('waits for a target to report sent, asking with the same token', async () => {
    prepare(port);
    script = { post: accepted, gets: [status('pending'), status('sent')] };
    const { code, output } = await notify(5);
    expect(code).toBe(0);
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      'POST /api/me/notify',
      'GET /api/me/notify/notice-12345678',
      'GET /api/me/notify/notice-12345678',
    ]);
    for (const entry of seen) expect(entry.authorization).toBe(`Bearer ${TOKEN}`);
    expect(output).toContain('delivered');
    expect(output).not.toContain(TOKEN);
  });

  it('says 2 when nothing is reported sent in time', async () => {
    prepare(port);
    script = { post: accepted, gets: [status('pending')] };
    const { code, output } = await notify(1);
    expect(code).toBe(2);
    expect(output).toContain('not reported delivered');
  });

  it('says 1 at once when every target gave up', async () => {
    prepare(port);
    script = { post: accepted, gets: [status('failed', 'telegram_403')] };
    const started = Date.now();
    const { code, output } = await notify(30);
    expect(code).toBe(1);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(output).toContain('telegram_403');
  });

  it('asks again when a status request fails, as while the API restarts', async () => {
    prepare(port);
    script = { post: accepted, gets: [{ status: 502, body: {} }, status('sent')] };
    expect((await notify(5)).code).toBe(0);
  });

  it('says 1 when nobody listens, and never asks after it', async () => {
    prepare(port);
    script = { post: { status: 201, body: { ...accepted.body, total: 0 } }, gets: [] };
    expect((await notify(5)).code).toBe(1);
    expect(seen.map((entry) => entry.method)).toEqual(['POST']);
  });

  it('says 1 when the API refuses', async () => {
    prepare(port);
    script = { post: { status: 403, body: { code: 'api_token_insufficient_scope' } }, gets: [] };
    expect((await notify(5)).code).toBe(1);
  });
});

describe('deploy/backup-alert.sh', () => {
  it('stays with eXocortex once the alert is reported sent', async () => {
    prepare(port);
    script = { post: accepted, gets: [status('sent')] };
    const output = await backupAlert(5);
    expect(output).toContain('delivered through eXocortex');
    expect(hermesCalls()).toEqual([]);
    const request = JSON.parse(seen[0]!.body) as { title: string; tag: string };
    expect(request.title).toMatch(/^TEST:/);
    expect(request.tag).toBe('backup-probe.service');
  });

  it('falls back to Hermes when the alert stays pending past the wait', async () => {
    prepare(port);
    script = { post: accepted, gets: [status('pending')] };
    const output = await backupAlert(1);
    expect(output).toContain('reported no delivery; falling back to Hermes');
    expect(output).toContain('delivered through Hermes');
    expect(hermesCalls()).toHaveLength(1);
    expect(hermesCalls()[0]).toContain('TEST:');
  });

  it('falls back to Hermes when every target failed', async () => {
    prepare(port);
    script = { post: accepted, gets: [status('failed', 'not_linked')] };
    await backupAlert(30);
    expect(hermesCalls()).toHaveLength(1);
  });

  it('falls back to Hermes when the API is gone', async () => {
    // A port nothing listens on: the one the stand-in had before it closed.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const closed = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    prepare(closed);
    script = { post: accepted, gets: [] };
    const output = await backupAlert(5);
    expect(output).toContain('did not take the alert');
    expect(hermesCalls()).toHaveLength(1);
    expect(seen).toEqual([]);
    expect(output).not.toContain(TOKEN);
  });
});
