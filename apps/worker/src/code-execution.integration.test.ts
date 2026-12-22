import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createLogger } from '@exocortex/logger';
import { type Broker, CODE_IMAGE, CODE_RUNTIME, createBroker } from '@exocortex/sandbox';

import { type CodeExecution, createCodeExecution } from './code-execution';

/**
 * Issue #209 against the pinned image: what a program can do, and above all
 * what it cannot. The broker runs in this process on a socket of its own; the
 * container it starts is the one a deployment starts.
 *
 * Needs Docker and the image; a machine without them skips, a pull is not
 * something a test decides.
 */
const PRESENT =
  spawnSync('docker', ['image', 'inspect', CODE_IMAGE], { stdio: 'ignore' }).status === 0;

describe.skipIf(!PRESENT)('the code sandbox', () => {
  let dir = '';
  let socketPath = '';
  let broker: Broker;
  const logger = createLogger({ name: 'code-execution-test', level: 'silent' });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'exocortex-code-it-'));
    socketPath = join(dir, 'broker.sock');
    broker = createBroker({ log: () => {} });
    await new Promise<void>((resolve) => broker.server.listen(socketPath, resolve));
  });

  afterAll(async () => {
    broker.stopAll();
    await new Promise<void>((resolve) => broker.server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  const execution = (maxExecutions = 10): CodeExecution =>
    createCodeExecution({ socketPath, maxExecutions, logger });
  const run = (code: string, input?: string) =>
    execution().execute({
      args: { code, ...(input === undefined ? {} : { input }) },
      untrustedOrigins: [],
      correlationId: 'test',
    });

  it('calculates with the data it was handed and says how it ran', async () => {
    const result = await run(
      'import csv, statistics, sys\nrows = list(csv.DictReader(sys.stdin))\n' +
        'print("Mittel", statistics.fmean(float(r["preis"]) for r in rows), "Überschuß")',
      'name,preis\na,1.5\nb,2.5\n',
    );
    expect(result.text).toContain('Mittel 2.0 Überschuß');
    expect(result).toMatchObject({
      isError: false,
      refused: false,
      execution: { runtime: CODE_RUNTIME, exitCode: 0, stopped: null },
    });
  });

  it('names the interpreter it really has', async () => {
    const { text } = await run('import platform; print("v=" + platform.python_version())');
    expect(text).toContain(`v=${CODE_RUNTIME.replace('Python ', '')}`);
  });

  it('hands back the traceback of a program that failed', async () => {
    const result = await run('x = 1\nprint(x / 0)');
    expect(result.isError).toBe(true);
    expect(result.text).toContain('line 2');
    expect(result.text).toContain('ZeroDivisionError');
  });

  it('reaches no network, no file of ours, no secret and no right', async () => {
    const { text } = await run(`
import glob, os, socket, subprocess
def attempt(name, work):
    try:
        print(name, "GELUNGEN", work())
    except Exception as error:
        print(name, "verwehrt", type(error).__name__)
attempt("internet", lambda: socket.create_connection(("1.1.1.1", 443), 3))
attempt("host", lambda: socket.create_connection(("172.17.0.1", 5432), 3))
attempt("dns", lambda: socket.getaddrinfo("example.org", 443))
attempt("schreiben", lambda: open("/etc/x", "w"))
attempt("programm", lambda: (open("/tmp/x", "w").write("#!/bin/sh\\n"), os.chmod("/tmp/x", 0o755), subprocess.run(["/tmp/x"], check=True)))
attempt("root", lambda: os.setuid(0))
attempt("mount", lambda: subprocess.run(["mount", "-t", "tmpfs", "x", "/mnt"], check=True, capture_output=True))
print("uid", os.getuid(), "netze", sorted(os.listdir("/sys/class/net")))
print("umgebung", sorted(set(os.environ) - {"PATH", "HOME", "HOSTNAME", "LANG", "GPG_KEY", "PYTHON_VERSION", "PYTHON_SHA256", "LC_CTYPE"}))
print("fremd", [p for p in ("/var/www", "/var/run/docker.sock", "/run/docker.sock", "/run/exocortex-sandbox") if os.path.exists(p)])
print("rechte", [l.split()[1] for l in open("/proc/self/status") if l.startswith("CapEff")])
print("daten", sorted(os.listdir("/tmp")))
`);
    expect(text).not.toContain('GELUNGEN');
    expect(text.match(/verwehrt/g)).toHaveLength(7);
    expect(text).toContain("uid 65534 netze ['lo']");
    expect(text).toContain('umgebung []');
    expect(text).toContain('fremd []');
    expect(text).toContain("rechte ['0000000000000000']");
    // Also what an earlier program left behind: nothing, each starts empty.
    expect(text).toContain("daten ['main.py', 'stdin', 'x']");
    // The refused name lookup alone takes the resolver five seconds.
  }, 40_000);

  it('gives its output the origin of what the run had read', async () => {
    const result = await execution().execute({
      args: { code: 'print(1)' },
      untrustedOrigins: ['web'],
      correlationId: 'test',
    });
    expect(result.untrustedOrigin).toBe('web');
    expect(result.text).toContain('FREMDINHALT');
    expect((await run('print(1)')).untrustedOrigin).toBeUndefined();
  });

  it('stops a program that takes too much memory', async () => {
    const result = await run('x = []\nwhile True: x.append(bytearray(50_000_000))');
    expect(result.isError).toBe(true);
    expect(result.execution?.exitCode === 0).toBe(false);
  });

  it('stops a program that prints without end', async () => {
    const result = await run('while True: print("a" * 1000)');
    expect(result.execution).toMatchObject({ stopped: 'output' });
    expect(result.text.length).toBeLessThan(20_000);
  });

  it('contains a program that starts processes without end', async () => {
    const result = await run(
      'import os, time\nn = 0\ntry:\n    while True:\n        if os.fork() == 0: time.sleep(5); os._exit(0)\n        n += 1\nexcept BlockingIOError: print("nach", n)',
    );
    const started = Number(/nach (\d+)/.exec(result.text)?.[1] ?? 'NaN');
    expect(started).toBeLessThan(64);
  });

  it('ends an endless loop at the time limit and runs others meanwhile', async () => {
    const [endless, ...others] = await Promise.all([
      run('while True: pass'),
      run('print("eins")'),
      run('print("zwei")'),
      run('print("drei")'),
    ]);
    expect(endless.execution).toMatchObject({ stopped: 'time' });
    expect(others.map((result) => result.isError)).toEqual([false, false, false]);
    // The broker answers before the daemon has cleared the container away.
    await expect
      .poll(
        () =>
          spawnSync('docker', ['ps', '-aq', '--filter', `ancestor=${CODE_IMAGE}`], {
            encoding: 'utf8',
          }).stdout,
        { timeout: 10_000 },
      )
      .toBe('');
  }, 60_000);
});
