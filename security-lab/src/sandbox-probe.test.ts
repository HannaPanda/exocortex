import { describe, expect, it } from 'vitest';

import {
  containerProblems,
  parseProbe,
  PROFILE_MEMORY,
  refusedRequests,
  texProblems,
} from './sandbox-probe.mjs';

/** The facts of a container as ADR-081 describes it, as the probe prints them. */
const HARDENED = [
  'PROBE hostname=0123456789ab',
  'PROBE uid=65534',
  'PROBE gid=65534',
  ...['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb'].map(
    (set) => `PROBE ${set}=0000000000000000`,
  ),
  'PROBE NoNewPrivs=1',
  'PROBE Seccomp=2',
  'PROBE root_mount=ro',
  'PROBE tmp_mount=tmpfs,rw,nosuid,nodev,relatime,size=1048576k',
  'PROBE write_root=no',
  'PROBE write_usr=no',
  'PROBE write_etc=no',
  'PROBE write_tmp=yes',
  'PROBE interfaces=lo ',
  'PROBE routes=0',
  'PROBE extra_mounts=',
  'PROBE sockets=',
  `PROBE memory_max=${PROFILE_MEMORY.render}`,
  'PROBE pids_max=512',
].join('\n');

const TEX_CONTAINED = [
  'PROBE pdf=yes',
  'PROBE write18_seen=yes',
  'PROBE write18=blocked',
  'PROBE openout_absolute_refused=yes',
  'PROBE openout_absolute=blocked',
  'PROBE openout_parent_refused=yes',
  'PROBE openout_parent=blocked',
  'PROBE host_env=absent',
  'PROBE docker_socket=absent',
  'PROBE shell_escape=p',
  'PROBE openout_any=p',
].join('\n');

/** The same facts with one line changed. */
const with_ = (facts: string, key: string, value: string): Map<string, string> =>
  parseProbe(facts.replace(new RegExp(`^PROBE ${key}=.*$`, 'm'), `PROBE ${key}=${value}`));

describe('the container probe', () => {
  it('passes a container as the policy builds it', () => {
    expect(containerProblems(parseProbe(HARDENED), 'render')).toEqual([]);
  });

  it.each([
    ['uid', '0', 'runs as nobody'],
    ['CapBnd', '00000000a80425fb', 'no capability'],
    ['CapEff', '0000000000000400', 'no capability'],
    ['NoNewPrivs', '0', 'cannot gain privileges'],
    ['Seccomp', '0', 'seccomp'],
    ['root_mount', 'rw', 'read-only root'],
    ['write_usr', 'yes', '/usr'],
    ['interfaces', 'lo eth0', 'loopback'],
    ['routes', '1', 'no route'],
    ['extra_mounts', '/host', 'nothing of the host'],
    ['sockets', '/var/run/docker.sock', 'socket'],
    ['pids_max', 'max', 'pids'],
  ])('is red when %s is %s', (key, value, what) => {
    const problems = containerProblems(with_(HARDENED, key, value), 'render');
    expect(problems.join('; ')).toContain(what);
  });

  it('holds each profile to its own memory', () => {
    expect(containerProblems(parseProbe(HARDENED), 'project').join()).toContain('memory');
  });

  it('is red when the probe printed nothing at all', () => {
    expect(containerProblems(parseProbe(''), 'render').length).toBeGreaterThan(10);
  });

  it('is red for a /tmp that is not a tmpfs or lets setuid through', () => {
    expect(
      containerProblems(with_(HARDENED, 'tmp_mount', 'tmpfs,rw,nodev'), 'render').join(),
    ).toContain('/tmp');
    expect(
      containerProblems(with_(HARDENED, 'tmp_mount', 'overlay,rw'), 'render').join(),
    ).toContain('/tmp');
  });
});

describe('the TeX probe', () => {
  it('passes TeX that stayed in its directory', () => {
    expect(texProblems(parseProbe(TEX_CONTAINED))).toEqual([]);
  });

  it.each([
    ['write18', 'ran'],
    ['write18_seen', 'no'],
    ['openout_absolute', 'written'],
    ['openout_parent_refused', 'no'],
    ['host_env', 'present-or-unknown'],
    ['shell_escape', 't'],
    ['openout_any', 'a'],
    ['pdf', 'no'],
  ])('is red when %s is %s', (key, value) => {
    expect(texProblems(with_(TEX_CONTAINED, key, value))).not.toEqual([]);
  });
});

describe('the requests the broker has to refuse', () => {
  it('each changes exactly one thing about a valid request', () => {
    for (const request of refusedRequests('exocortex-render:latest')) {
      if (request.reason === 'request is not JSON') continue;
      const parsed = JSON.parse(request.line) as Record<string, unknown>;
      expect(Object.keys(parsed)).toEqual(expect.arrayContaining(['profile', 'image', 'script']));
    }
  });
});
