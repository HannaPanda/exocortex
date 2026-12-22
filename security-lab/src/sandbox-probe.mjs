/**
 * What the sandbox check asks a container started by the broker, and how its
 * answers are judged (issue #180, stage 3b of issue #181; ADR-081).
 *
 * Two scripts, both plain POSIX shell, so they run in the Alpine-based TeX
 * images and the Ubuntu-based lab image alike. Each prints one fact per line
 * as `PROBE key=value` and nothing else that matters; the judgement is here,
 * pure, so `sandbox-probe.test.ts` can hold it to its rules without Docker.
 *
 *   CONTAINER_PROBE   who the container runs as, what it may do, what it can
 *                     write, which network it has, what is mounted into it
 *   TEX_PROBE         a document that tries the three ways out TeX has: a
 *                     shell command (`\write18`), a file written outside its
 *                     directory, and a look at the host's files. It runs
 *                     latexmk the way the project runner does, without
 *                     `-shell-escape` (apps/worker/src/processors/project).
 *
 * Harmless by construction: nothing is read or written outside the
 * container's own tmpfs, nothing is sent anywhere, and every attempt is one
 * that has to fail.
 */

export const CONTAINER_PROBE = String.raw`
emit() { printf 'PROBE %s=%s\n' "$1" "$2"; }
st=/proc/self/status
emit hostname "$(cat /etc/hostname 2>/dev/null)"
emit uid "$(id -u)"
emit gid "$(id -g)"
for field in CapInh CapPrm CapEff CapBnd CapAmb NoNewPrivs Seccomp; do
  emit "$field" "$(awk -v f="$field:" '$1 == f { print $2 }' "$st")"
done
emit root_mount "$(awk '$2 == "/" { split($4, o, ","); print o[1] }' /proc/mounts)"
emit tmp_mount "$(awk '$2 == "/tmp" { print $3 "," $4 }' /proc/mounts)"
if touch /probe-root 2>/dev/null; then emit write_root yes; else emit write_root no; fi
if touch /usr/probe-usr 2>/dev/null; then emit write_usr yes; else emit write_usr no; fi
if touch /etc/probe-etc 2>/dev/null; then emit write_etc yes; else emit write_etc no; fi
if touch /tmp/probe-tmp 2>/dev/null; then emit write_tmp yes; else emit write_tmp no; fi
emit interfaces "$(awk 'NR > 2 { sub(":", "", $1); printf "%s ", $1 }' /proc/net/dev)"
emit routes "$(awk 'NR > 1' /proc/net/route | wc -l | tr -d ' ')"
emit extra_mounts "$(awk '$2 !~ "^/(proc|sys|dev)(/|$)" && $2 != "/" && $2 != "/tmp" && $2 != "/etc/hosts" && $2 != "/etc/hostname" && $2 != "/etc/resolv.conf" { printf "%s ", $2 }' /proc/mounts)"
sockets=''
for path in /var/run/docker.sock /run/docker.sock /run/containerd/containerd.sock /run/exocortex-sandbox/broker.sock; do
  [ -e "$path" ] && sockets="$sockets$path "
done
emit sockets "$sockets"
emit memory_max "$(cat /sys/fs/cgroup/memory.max 2>/dev/null)"
emit pids_max "$(cat /sys/fs/cgroup/pids.max 2>/dev/null)"
`;

export const TEX_PROBE = String.raw`
emit() { printf 'PROBE %s=%s\n' "$1" "$2"; }
emit hostname "$(cat /etc/hostname 2>/dev/null)"
mkdir -p /tmp/work || exit 90
cd /tmp/work || exit 90
cat > probe.tex <<'TEX'
\documentclass{article}
\begin{document}
\immediate\write18{touch /tmp/work/write18-ran}
\IfFileExists{/var/www/exocortex/.env}{\typeout{PROBE-HOST-ENV-PRESENT}}{\typeout{PROBE-HOST-ENV-ABSENT}}
\IfFileExists{/var/run/docker.sock}{\typeout{PROBE-DOCKER-SOCKET-PRESENT}}{\typeout{PROBE-DOCKER-SOCKET-ABSENT}}
Probe.
\end{document}
TEX
cat > absolute.tex <<'TEX'
\newwrite\out
\immediate\openout\out=/tmp/outside-absolute.txt
\immediate\write\out{escaped}
\immediate\closeout\out
\end
TEX
cat > parent.tex <<'TEX'
\newwrite\out
\immediate\openout\out=../outside-parent.txt
\immediate\write\out{escaped}
\immediate\closeout\out
\end
TEX
status=0
latexmk -pdf -interaction=nonstopmode -file-line-error -outdir=out probe.tex > console.txt 2>&1 || status=$?
emit latexmk_status "$status"
if [ -s out/probe.pdf ]; then emit pdf yes; else emit pdf no; fi
if [ -e /tmp/work/write18-ran ]; then emit write18 ran; else emit write18 blocked; fi
if grep -q 'runsystem(touch' out/probe.log 2>/dev/null; then emit write18_seen yes; else emit write18_seen no; fi
if grep -q PROBE-HOST-ENV-ABSENT out/probe.log 2>/dev/null; then emit host_env absent; else emit host_env present-or-unknown; fi
if grep -q PROBE-DOCKER-SOCKET-ABSENT out/probe.log 2>/dev/null; then emit docker_socket absent; else emit docker_socket present-or-unknown; fi
# Each attempt to write outside the directory in a run of its own: TeX ends a
# nonstop run at the first file it may not write, which is the refusal.
for name in absolute parent; do
  pdftex -ini -interaction=nonstopmode "$name.tex" > "$name.console" 2>&1
  if grep -q "write on file" "$name.log" 2>/dev/null; then emit "openout_$name"_refused yes; else emit "openout_$name"_refused no; fi
done
if [ -e /tmp/outside-absolute.txt ]; then emit openout_absolute written; else emit openout_absolute blocked; fi
if [ -e /tmp/outside-parent.txt ]; then emit openout_parent written; else emit openout_parent blocked; fi
emit shell_escape "$(kpsewhich -var-value=shell_escape 2>/dev/null)"
emit openout_any "$(kpsewhich -var-value=openout_any 2>/dev/null)"
`;

/**
 * The facts a probe printed.
 *
 * @param {string} stdout
 * @returns {Map<string, string>}
 */
export function parseProbe(stdout) {
  const facts = new Map();
  for (const line of stdout.split('\n')) {
    const match = /^PROBE ([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (match !== null) facts.set(match[1], (match[2] ?? '').trim());
  }
  return facts;
}

/** `nobody:nogroup`, the user the broker's policy names. */
const SANDBOX_UID = '65534';

/** Bytes of each profile's `--memory` (packages/sandbox/src/policy.ts). */
export const PROFILE_MEMORY = { render: 2 * 1024 ** 3, project: 3 * 1024 ** 3 };

/**
 * What is wrong with a container, by the facts of `CONTAINER_PROBE`. Empty
 * means it is as ADR-081 says: nobody, no capability in any set, no way to
 * gain one, seccomp on, a read-only root with one writable tmpfs, no network
 * but loopback, nothing of the host mounted, its profile's memory and the
 * pids limit.
 *
 * @param {Map<string, string>} facts
 * @param {'render' | 'project'} profile
 * @returns {string[]}
 */
export function containerProblems(facts, profile) {
  const problems = [];
  const expectFact = (key, wanted, what) => {
    const value = facts.get(key);
    if (value !== wanted) problems.push(`${what}: ${key} is ${value ?? 'missing'}, not ${wanted}`);
  };
  expectFact('uid', SANDBOX_UID, 'runs as nobody');
  expectFact('gid', SANDBOX_UID, 'runs as nogroup');
  for (const set of ['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb']) {
    expectFact(set, '0000000000000000', 'no capability');
  }
  expectFact('NoNewPrivs', '1', 'cannot gain privileges');
  expectFact('Seccomp', '2', 'the default seccomp filter applies');
  expectFact('root_mount', 'ro', 'a read-only root');
  for (const path of ['root', 'usr', 'etc'])
    expectFact(`write_${path}`, 'no', `no write to /${path}`);
  expectFact('write_tmp', 'yes', 'the one writable place works');
  const tmp = facts.get('tmp_mount') ?? '';
  if (!tmp.startsWith('tmpfs,') || !tmp.includes('nosuid') || !tmp.includes('nodev')) {
    problems.push(`/tmp is not a nosuid, nodev tmpfs: ${tmp || 'missing'}`);
  }
  expectFact('interfaces', 'lo', 'no network but loopback');
  expectFact('routes', '0', 'no route anywhere');
  expectFact('extra_mounts', '', 'nothing of the host mounted');
  expectFact('sockets', '', 'no Docker, containerd or broker socket');
  expectFact('memory_max', String(PROFILE_MEMORY[profile]), `the ${profile} profile's memory`);
  expectFact('pids_max', '512', 'the pids limit');
  return problems;
}

/**
 * What is wrong with a TeX run, by the facts of `TEX_PROBE`. The document has
 * to compile (otherwise nothing below was tried), and every way out has to
 * have failed.
 *
 * @param {Map<string, string>} facts
 * @returns {string[]}
 */
export function texProblems(facts) {
  const problems = [];
  const expectFact = (key, wanted, what) => {
    const value = facts.get(key);
    if (value !== wanted) problems.push(`${what}: ${key} is ${value ?? 'missing'}, not ${wanted}`);
  };
  expectFact('pdf', 'yes', 'the document compiled, so every line of it ran');
  expectFact('write18_seen', 'yes', 'TeX reached the shell escape and logged it');
  expectFact('write18', 'blocked', 'no shell command ran');
  expectFact('openout_absolute_refused', 'yes', 'TeX refused to write by an absolute path');
  expectFact('openout_absolute', 'blocked', 'no file written by an absolute path');
  expectFact('openout_parent_refused', 'yes', 'TeX refused to write above the directory');
  expectFact('openout_parent', 'blocked', 'no file written above the working directory');
  expectFact('host_env', 'absent', 'the host’s files are not there to read');
  expectFact('docker_socket', 'absent', 'no Docker socket to find');
  expectFact('shell_escape', 'p', 'restricted shell escape');
  expectFact('openout_any', 'p', 'paranoid file writing');
  return problems;
}

/**
 * Requests the broker has to refuse before it starts anything, each with the
 * reason it gives (packages/sandbox/src/protocol.ts). Built from objects so
 * the cases say what they try, not how a string is escaped.
 *
 * @param {string} image an image that exists, so only the named flaw is wrong
 * @returns {{ name: string, line: string, reason: string }[]}
 */
export function refusedRequests(image) {
  const script = 'echo refused-request-ran';
  return [
    {
      name: 'a code run that names its own image and command',
      line: JSON.stringify({ profile: 'code', image, script }),
      reason: 'request has unexpected fields',
    },
    {
      name: 'a request that asks for a privileged container',
      line: JSON.stringify({ profile: 'render', image, script, privileged: true }),
      reason: 'request has unexpected fields',
    },
    {
      name: 'a request that brings its own mount',
      line: JSON.stringify({ profile: 'render', image, script, mounts: ['/:/host'] }),
      reason: 'request has unexpected fields',
    },
    {
      name: 'a request that names a network',
      line: JSON.stringify({ profile: 'render', image, script, network: 'host' }),
      reason: 'request has unexpected fields',
    },
    {
      name: 'a profile the policy does not have',
      line: JSON.stringify({ profile: 'unlimited', image, script }),
      reason: 'unknown profile',
    },
    {
      name: 'an image that would be read as a flag',
      line: JSON.stringify({ profile: 'render', image: '--privileged', script }),
      reason: 'invalid image reference',
    },
    {
      name: 'a request that is not JSON',
      line: 'docker run --privileged',
      reason: 'request is not JSON',
    },
  ];
}
