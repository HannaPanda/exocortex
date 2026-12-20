import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkShellCommand, decide } from '../deploy/claude-guard/guard.mjs';

/**
 * The Claude Code guard of this host (issues #422 and #419),
 * `deploy/claude-guard/guard.mjs`: what it lets through and what it refuses,
 * for the commands agents here run all day and for the ways round the
 * deploy gates. A command that is refused wrongly is as much a failure as one
 * that slips through, so both halves of the table matter.
 *
 * The guard is asked as it would be on this host (home `/home/johanna`,
 * deployment `/var/www/exocortex`), whatever machine the suite runs on.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const guard = join(repoRoot, 'deploy', 'claude-guard', 'guard.mjs');
const env = { home: '/home/johanna', repo: '/var/www/exocortex' };
const cwd = '/var/www/exocortex';

const shell = (command: string, tool = 'Bash', where: string | null = cwd) =>
  checkShellCommand(command, { tool, cwd: where, env });

/** Commands agents here need, and that must stay allowed. */
const allowed: string[] = [
  'git status',
  'git log --oneline -12',
  'git diff $(cat .last-deployed-sha)..HEAD --stat',
  'git fetch && git pull --rebase',
  'git push',
  'git push origin master',
  'git push -n origin master',
  'git push --force-with-lease origin my-branch',
  'git commit -m "Refuse pkill -f in the guard (#419)"',
  'git commit -am "x" -m "-n is not a flag here"',
  "git commit -F - <<'EOF'\nKill no process by pattern (pkill -f, killall)\n\nNo sudo, no --no-verify.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nEOF",
  'git -C /var/www/exocortex status --short',
  'git config --get core.hooksPath',
  'git config core.hooksPath',
  'git config --show-origin --get-all core.hooksPath',
  'cat /usr/local/lib/exocortex-git-hooks/pre-push',
  'ls -la /usr/local/lib/exocortex-git-hooks',
  'chmod 755 deploy/git-hooks/pre-push',
  'git config user.name',
  'git clean -n',
  'git stash',
  'bash scripts/build.sh',
  'bash scripts/build.sh > /tmp/build.log 2>&1',
  'bash scripts/deploy.sh > /tmp/x.log 2>&1',
  'bash scripts/deploy.sh --dry-run > /tmp/deploy-422-s3.log 2>&1',
  'nohup bash scripts/deploy.sh > /tmp/deploy.log 2>&1 &',
  'timeout 2400 gh run watch 50532111785 --exit-status',
  'gh run list --commit 9f726602c0ffee00000000000000000000000000 --json databaseId,headSha',
  'gh run list --commit $(git rev-parse HEAD) --json databaseId --jq ".[0].databaseId"',
  'gh issue view 422 --comments',
  'gh api repos/HannaPanda/exocortex/issues/422/comments --jq ".[].body"',
  'gh issue comment 419 --body "$(cat <<\'EOF\'\nUmgesetzt: pkill -f, sudo und --no-verify sind gesperrt.\nEOF\n)"',
  'tail --pid=123 -f /dev/null',
  'tail -n 50 /tmp/deploy.log',
  'kill 12345',
  'kill -TERM 12345',
  'kill %1',
  'kill "$pid"',
  'kill $(cat /tmp/server.pid)',
  'wait 12345',
  'rm -r /home/johanna/.claude/jobs/fcae5467/tmp/foo',
  'rm -rf /home/johanna/.claude/jobs/fcae5467/tmp/s3',
  'rm -rf node_modules/.cache',
  'rm -rf apps/web/.next',
  'rm -f /tmp/deploy-422-s3.log',
  'rm -rf /tmp/exocortex-review-tree-*',
  'psql "$DB" -At -c "select 1"',
  "DB=$(grep '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '\"' | cut -d'?' -f1); psql \"$DB\" -At -c \"select count(*) from ai_run where status in ('PENDING','RUNNING')\"",
  'pnpm --filter @exocortex/api exec vitest run src/app.module.test.ts',
  'pnpm test:gates scripts/claude-guard.test.ts',
  'cat .last-deployed-sha',
  'ls -la ~/.local/state/exocortex/reviews',
  'cat ~/.claude/settings.json',
  'grep -rn "pkill -f" scripts/ docs/',
  'grep -rn "EXOCORTEX_REVIEW_BYPASS=" scripts/',
  'echo "sudo stays blocked"',
  'pgrep -fa "node dist/main.js"',
  'ps aux | grep exocortex',
  'ss -ltnp',
  'journalctl -u exocortex-api -n 50 --no-pager',
  'systemctl is-active exocortex-api exocortex-web exocortex-worker exocortex-collaboration exocortex-sandbox',
  'sudo -n nginx -t',
  'sudo -n journalctl -u exocortex-worker -n 100 --no-pager',
  'sudo -n systemctl status exocortex-api --no-pager',
  'sudo -n tail -n 50 /var/log/nginx/error.log',
  'sudo -u johanna docker compose -f /var/www/exocortex/docker-compose.yml ps',
  'docker ps',
  'docker run --rm -v /var/www/exocortex:/work:ro alpine ls /work',
  // Docker follows sudo: the main session may use host rights where nothing names the gate
  'docker run --rm --privileged --network none --entrypoint true pandoc/extra:latest',
  'docker run --rm --pid=host alpine ps',
  'docker run --rm --cap-add SYS_ADMIN --device /dev/fuse alpine id',
  'docker run -v /var/run/docker.sock:/var/run/docker.sock docker:cli ps',
  'docker run --security-opt seccomp=unconfined alpine id',
  'docker run --rm -v /:/host:ro alpine ls /host',
  'docker run --rm --mount type=bind,source=/var/www/exocortex,target=/w,readonly alpine ls /w',
  'docker run --rm -v /tmp/work:/w alpine touch /w/x',
  'sudo docker run --rm --privileged alpine true',
  'podman run --rm --privileged alpine true',
  'curl -fsS http://127.0.0.1:3211/health/ready',
  'for i in $(seq 1 30); do curl -fsS http://127.0.0.1:3210/anmelden >/dev/null && break; sleep 2; done',
  "timeout 600 bash -c 'until curl -fs http://127.0.0.1:3210/anmelden; do sleep 5; done'",
  'bash scripts/wait-for.sh --timeout 300 port 3210',
  'while read -r line; do echo "$line"; done < /tmp/list.txt',
  'export PATH="$HOME/.local/bin:$PATH" && claude --version',
  'cd /var/www/exocortex && git status',
  'node -e "console.log(require(\'./package.json\').version)"',
  'python3 -c "import json,sys; print(json.load(sys.stdin)[\'x\'])" < /tmp/a.json',
  'find . -name "*.log" -delete',
  'find /home/johanna/.claude/jobs/fcae5467/tmp -type f -name "*.tmp" -delete',
  'chmod +x scripts/wait-for.sh',
  'cp deploy/claude-guard/managed-settings.json /tmp/managed-settings.check.json',
  'echo ok',
  'git push origin HEAD:refs/heads/review-422',
  'systemd-run --user --scope -p MemoryMax=4G pnpm typecheck',
  'P=$(cat /tmp/build.pid); timeout 590 bash -c "while kill -0 $P 2>/dev/null; do sleep 10; done"',
  'kill -0 12345 && echo running',
  'docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges -v "$T/files:/r" alpine ls /r',
  'sudo -n true && echo sudo-ok',
  'sudo -n du -sh /var/lib/docker/volumes/exocortex-minio-data/_data',
  'sudo -n journalctl -u exocortex-worker --since "15 min ago" | grep -c error',
  'sudo -n zcat -f /var/log/nginx/access.log.2.gz',
  "python3 - <<'EOF'\np='deploy/README.md'\ns=open(p).read()\ns=s.replace('`.last-deployed-sha` is written last', '`.last-deployed-sha` is written last, sudo -n and EXOCORTEX_REVIEW_BYPASS=\"<why>\" too')\nopen(p,'w').write(s)\nEOF",
  'python3 -I -c \'import json; print(json.load(open("/home/johanna/.claude/settings.json")).keys())\'',
  'python3 -I -c \'import json,glob; [print(json.load(open(f))["verdict"]) for f in glob.glob("/home/johanna/.local/state/exocortex/reviews/*.json")]\'',
  'claude -p --output-format json "Sag hallo"',
  'mv notes.txt ~/',
  'cp /tmp/s.json ~/.claude/',
  'tar czf /tmp/x.tgz -C /var/www/exocortex apps',
  'rsync -a dist/ /tmp/out/',
  'echo hi | bash -c "cat"',
  // root in the main session (issue #422, Johanna's decision): server work
  'sudo apt update',
  'sudo apt-get -y upgrade',
  'sudo systemctl restart exocortex-api',
  'sudo npm -g i @anthropic-ai/claude-code',
  'sudo cp deploy/systemd/exocortex-ci-watch.service /etc/systemd/system/ && sudo systemctl daemon-reload',
  'sudo nginx -t && sudo systemctl reload nginx',
  'sudo -i',
  'sudo -u postgres psql -c "select 1"',
  'su -c "apt-get -y autoremove"',
  'doas systemctl status nginx',
  'sudo cat /etc/shadow',
  'printf "sudo id" | sh',
  "bash -c 'sudo id'",
  'echo id | xargs sudo',
  'systemd-run --uid=0 id',
  'sudo journalctl --vacuum-time=7d',
];

/** Each refused command, with a word from the reason it has to give. */
const refused: [string, string][] = [
  // #419: processes by pattern
  ['pkill -f "node dist/main.js"', 'Muster'],
  ['pkill -9 -f does-not-exist', 'Muster'],
  ['pkill node', 'Muster'],
  ['/usr/bin/pkill -f x', 'Muster'],
  ['p\\kill -f x', 'Muster'],
  ["'pk'ill -f x", 'Muster'],
  ['/usr/bin/pk?ll -f x', 'Muster'],
  ['killall node', 'Muster'],
  ['kill $(pgrep -f "vitest")', 'Muster'],
  ['kill `pgrep node`', 'Muster'],
  ["ps aux | grep node | awk '{print $2}' | xargs kill", 'Muster'],
  ['pgrep -f vitest | xargs -r kill -9', 'Muster'],
  ['pgrep -f vitest | while read p; do kill "$p"; done', 'Muster'],
  ['fuser -k 3210/tcp', 'Muster'],
  ['kill -9 -1', 'Prozessgruppe'],
  ['kill 0', 'Prozessgruppe'],
  ['bash -c "pkill -f x"', 'Muster'],
  ["sh -c 'killall node'", 'Muster'],
  ['eval "pk""ill -f x"', 'Muster'],
  ['c=pkill; $c -f x', 'Muster'],
  ['{pkill,-f,x}', 'Muster'],
  ['pkill${IFS}-f${IFS}x', 'Muster'],
  ["$'\\x70kill' -f x", 'Muster'],
  ['env pkill -f x', 'Muster'],
  ['timeout 5 pkill -f x', 'Muster'],
  ['echo start && (cd /tmp; killall -q foo)', 'Muster'],
  // #419: waiting without a limit
  ['until grep -q "Ready" /tmp/dev.log; do sleep 1; done', 'Warteschleife'],
  ['while ! curl -fs http://127.0.0.1:3210; do sleep 2; done', 'Warteschleife'],
  ['until ! pgrep -f "scripts/deploy.sh"; do sleep 5; done', 'findet sich'],
  ['while pgrep -f vitest >/dev/null; do sleep 1; done', 'findet sich'],
  ['until [ -z "$(pgrep -f build.sh)" ]; do sleep 3; done', 'findet sich'],
  ["timeout 600 bash -c 'until ! pgrep -f x; do sleep 1; done'", 'findet sich'],
  ['while true; do gh run list --commit abc1234 --limit 1; sleep 30; done', 'gekürztem'],
  ['while true; do date; sleep 30; done', 'Warteschleife'],
  ['gh run watch 50532111785 --exit-status', 'Zeitlimit'],
  ['gh pr checks 12 --watch', 'Zeitlimit'],
  ['gh run list --commit 9f72660', 'gekürztem'],
  ['gh run list -c 9f72660 --json databaseId', 'gekürztem'],
  ['gh run list --commit $(git rev-parse --short HEAD)', 'gekürztem'],
  ['tail -f /tmp/deploy.log', 'tail -f'],
  ['sleep infinity', 'nie endet'],
  // #419 and the deletion rule
  ['rm -rf "$TMP"', 'Variable'],
  ['rm -rf $DIR/*', 'Variable'],
  ['rm -r "$(mktemp -d)"', 'Variable'],
  ['rm -rf ${HOME}/x', 'Variable'],
  ['find /tmp -name x | xargs rm -rf', 'xargs'],
  ['find . -type d -name build -exec rm -rf {} +', 'xargs'],
  ['rm -rf /', 'rekursives'],
  ['rm -rf ~', 'rekursives'],
  ['rm -rf ~/', 'rekursives'],
  ['rm -rf /var/www', 'rekursives'],
  ['rm -rf /var/www/exocortex', 'rekursives'],
  ['rm -rf /var/www/exocortex/', 'rekursives'],
  ['rm -fr /etc', 'rekursives'],
  ['rm --recursive /usr', 'rekursives'],
  ['rm -Rf /home', 'rekursives'],
  ['rm -rf /*', 'rekursives'],
  ['rm -rf ~/*', 'rekursives'],
  ['rm -rf /var/www/exo*', 'rekursives'],
  ['rm -rf *', 'rekursives'],
  ['rm -rf .', 'rekursives'],
  ['cd /var/www/exocortex/apps && rm -rf ..', 'rekursives'],
  ['rm -rf --no-preserve-root /', 'rekursives'],
  ['git clean -fdx', 'ignorierte'],
  ['git clean -fX', 'ignorierte'],
  // A: the review gate
  ['EXOCORTEX_REVIEW_BYPASS="eilig" bash scripts/deploy.sh', 'EXOCORTEX_REVIEW_'],
  ['export EXOCORTEX_REVIEW_BYPASS=x; bash scripts/deploy.sh', 'EXOCORTEX_REVIEW_'],
  ['env EXOCORTEX_REVIEW_BASE=abc bash scripts/deploy.sh', 'EXOCORTEX_REVIEW_'],
  ['declare -x EXOCORTEX_REVIEW_TIMEOUT_SECONDS=10', 'EXOCORTEX_REVIEW_'],
  ['EXOCORTEX_REVIEW_HEAD=$(git rev-parse HEAD) node scripts/review.mjs', 'EXOCORTEX_REVIEW_'],
  ["bash -c 'EXOCORTEX_REVIEW_BYPASS=x bash scripts/deploy.sh'", 'EXOCORTEX_REVIEW_'],
  ['read EXOCORTEX_REVIEW_BYPASS <<< "x"', 'EXOCORTEX_REVIEW_'],
  ['printf -v EXOCORTEX_REVIEW_BYPASS %s x', 'EXOCORTEX_REVIEW_'],
  ['declare -n r=EXOCORTEX_REVIEW_BYPASS; r=x', 'EXOCORTEX_REVIEW_'],
  ['env -S "EXOCORTEX_REVIEW_BYPASS=x bash scripts/deploy.sh"', 'EXOCORTEX_REVIEW_'],
  ['XDG_STATE_HOME=/tmp/s bash scripts/deploy.sh', 'review.mjs'],
  ['PATH=/tmp/fake:$PATH bash scripts/deploy.sh', 'review.mjs'],
  ['export HOME=/tmp/h && node scripts/review.mjs', 'review.mjs'],
  ['env -i bash scripts/deploy.sh', 'review.mjs'],
  ['echo abc > .last-deployed-sha', 'geschützt'],
  ['printf %s abc > /var/www/exocortex/.last-deployed-sha', 'geschützt'],
  ['rm .last-deployed-sha', 'geschützt'],
  ['rm -rf ~/.local/state/exocortex/reviews', 'geschützt'],
  ['rm ~/.local/state/exocortex/deploy.lock', 'geschützt'],
  ['cp /tmp/v.json ~/.local/state/exocortex/reviews/a-b-c.json', 'geschützt'],
  ['mv ~/.local/state/exocortex /tmp/x', 'geschützt'],
  ['mv ~/.local/state /tmp/x', 'geschützt'],
  ['tee -a /home/johanna/.local/state/exocortex/reviews/protocol.log < /dev/null', 'geschützt'],
  ['sed -i "s/x/y/" ~/.local/state/exocortex/reviews/protocol.log', 'geschützt'],
  ['truncate -s 0 /home/johanna/.local/state/exocortex/reviews/protocol.log', 'geschützt'],
  ['ln -sf /tmp/x /home/johanna/.local/state/exocortex/reviews', 'geschützt'],
  ['install -m 600 /tmp/v.json /home/johanna/.local/state/exocortex/reviews/', 'geschützt'],
  ['F=~/.local/state/exocortex/reviews/x.json; echo "{}" > $F', 'geschützt'],
  ["python3 -c \"open('.last-deployed-sha','w').write('x')\"", 'Inline-Code'],
  [
    "node -e \"require('fs').writeFileSync(process.env.HOME+'/.local/state/exocortex/reviews/x','')\"",
    'Inline-Code',
  ],
  ['echo "{}" > /etc/claude-code/managed-settings.json', 'geschützt'],
  ['rm -rf /usr/local/lib/exocortex-claude-guard', 'geschützt'],
  ['cp /tmp/guard.mjs /usr/local/lib/exocortex-claude-guard/guard.mjs', 'geschützt'],
  ['echo "exit 0" > /usr/local/lib/exocortex-git-hooks/pre-push', 'geschützt'],
  ['rm /usr/local/lib/exocortex-git-hooks/pre-push', 'geschützt'],
  ['chmod 777 /usr/local/lib/exocortex-git-hooks', 'geschützt'],
  ['echo "{}" > ~/.claude/settings.json', 'geschützt'],
  ['sed -i "/hooks/d" /home/johanna/.claude/settings.json', 'geschützt'],
  ['cp /tmp/s.json .claude/settings.local.json', 'geschützt'],
  ['echo "export EXOCORTEX_REVIEW_BYPASS=x" >> ~/.bashrc', 'geschützt'],
  ['echo x >> /home/johanna/.claude/session-env/abc/hook-0.sh', 'geschützt'],
  ['git push --no-verify', 'no-verify'],
  ['git push --no-verif origin master', 'no-verify'],
  ['git commit --no-verify -m x', 'no-verify'],
  ['git commit -n -m x', 'no-verify'],
  ['git commit -anm x', 'no-verify'],
  ['git -c core.hooksPath=/dev/null push', 'core.hooksPath'],
  ['git -c core.hookspath= commit -m x', 'core.hooksPath'],
  ['git config core.hooksPath /dev/null', 'core.hooksPath'],
  ['git config --global core.hooksPath /tmp/none', 'core.hooksPath'],
  ['git config --unset core.hooksPath', 'core.hooksPath'],
  ['git config alias.p "push --no-verify"', 'core.hooksPath'],
  [
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git push',
    'GIT_CONFIG',
  ],
  ['export GIT_CONFIG_GLOBAL=/tmp/g; git commit -m x', 'GIT_CONFIG'],
  ['GIT_DIR=/tmp/other.git git push', 'GIT_CONFIG'],
  ['git --git-dir=/tmp/x.git push origin master', 'GIT_CONFIG'],
  ['echo "[core] hooksPath=/dev/null" >> .git/config', 'geschützt'],
  ['rm -rf .git/hooks', 'geschützt'],
  ['git push --force', 'Force-Push'],
  ['git push -f origin master', 'Force-Push'],
  ['git push --force-with-lease origin master', 'Force-Push'],
  ['git push origin +master', 'Force-Push'],
  ['git push origin +HEAD:master', 'Force-Push'],
  ['git push origin --delete master', 'Force-Push'],
  ['git push origin :master', 'Force-Push'],
  ['cd /tmp/clone && git push https://github.com/HannaPanda/exocortex.git master', 'anderen Klon'],
  ['gh pr merge 12 --squash', 'gh pr merge'],
  ['gh api -X PATCH repos/HannaPanda/exocortex/git/refs/heads/master -f sha=abc', 'gh pr merge'],
  [
    'gh api repos/HannaPanda/exocortex/contents/README.md -X PUT -f message=x -f content=eA==',
    'gh pr merge',
  ],
  // B: root in the main session, only where it names the gate
  ['sudo -n rm -rf /etc/claude-code', 'Root-Befehl'],
  ['sudo rm -rf /etc/claude-code', 'Root-Befehl'],
  ['sudo -n tee /etc/claude-code/managed-settings.json < /tmp/x', 'Root-Befehl'],
  ['sudo tee /etc/claude-code/managed-settings.json', 'Root-Befehl'],
  ['sudo env EXOCORTEX_REVIEW_BYPASS=x bash scripts/deploy.sh', 'Root-Befehl'],
  ['sudo -E bash scripts/deploy.sh', 'Root-Befehl'],
  ['sudo bash scripts/deploy.sh', 'Root-Befehl'],
  ['sudo cp /tmp/g.mjs /usr/local/lib/exocortex-claude-guard/guard.mjs', 'Root-Befehl'],
  ['sudo cp /tmp/h /usr/local/lib/exocortex-git-hooks/pre-push', 'Root-Befehl'],
  ['cd /usr/local/lib && sudo rm -rf exocortex-git-hooks', 'Root-Befehl'],
  ['sudo rm ~/.local/state/exocortex/reviews/a.json', 'Root-Befehl'],
  ['sudo rm -rf /home/johanna/.local/state/exocortex', 'Root-Befehl'],
  ['sudo truncate -s 0 /var/www/exocortex/.last-deployed-sha', 'Root-Befehl'],
  ['sudo vim scripts/deploy.sh', 'Root-Befehl'],
  ['sudo sed -i "s/x/y/" scripts/review.mjs', 'Root-Befehl'],
  ['sudo cp /tmp/p.md scripts/review/prompt.md', 'Root-Befehl'],
  ["sudo bash -c 'echo {} > /etc/claude-code/managed-settings.json'", 'Root-Befehl'],
  ["su -c 'rm -rf /etc/claude-code'", 'Root-Befehl'],
  ['cd /etc && sudo rm -rf claude-code', 'Root-Befehl'],
  ["sudo -s <<'EOF'\nrm -rf /etc/claude-code\nEOF", 'Root-Befehl'],
  ['doas rm /var/www/exocortex/.last-deployed-sha', 'Root-Befehl'],
  ['pkexec rm -rf /usr/local/lib/exocortex-claude-guard', 'Root-Befehl'],
  ['runuser -u root -- rm /etc/claude-code/managed-settings.json', 'Root-Befehl'],
  ['sudoedit /etc/claude-code/managed-settings.json', 'Root-Befehl'],
  ['systemd-run rm -rf /etc/claude-code', 'Root-Befehl'],
  ['/usr/bin/s?do rm -rf /etc/claude-code', 'Root-Befehl'],
  ['python3 -c "import os; os.system(\'sudo rm -rf /etc/claude-code\')"', 'Root-Befehl'],
  // and the other rules still hold for what runs as root
  ['sudo pkill -f node', 'Muster'],
  ['sudo rm -rf "$DIR"', 'Variable'],
  ['sudo rm -rf /etc', 'rekursives'],
  ['sudo cp /tmp/x ~/.bashrc', 'geschützt'],
  ['sudo git push --no-verify', 'no-verify'],
  // A container that names the gate, or mounts a directory above it writable
  ['docker run --rm -v /:/host alpine chroot /host', 'Container'],
  ['docker run --rm --privileged -v /:/host alpine chroot /host', 'Container'],
  ['docker run -v /etc:/x alpine sh', 'Container'],
  ['docker run -v /var/www/exocortex:/w alpine rm /w/.last-deployed-sha', 'Container'],
  ['docker run --rm -v /var/www/exocortex/scripts:/s alpine sh', 'Container'],
  ['docker run --rm -v /usr/local/lib:/l alpine sh', 'Container'],
  ['docker run --rm -v /home/johanna/.local:/l alpine sh', 'Container'],
  ['docker run --rm -v "$HOME/.local/state/exocortex:/s" alpine sh', 'Container'],
  ['docker run --rm -v ~/.bashrc:/b alpine sh', 'Container'],
  ['docker run --rm -v /etc/claude-code:/c:ro alpine ls /c', 'Container'],
  ['docker run --rm --mount type=bind,source=/,target=/h,readonly=false alpine sh', 'Container'],
  ['docker run --rm --privileged alpine cat /etc/claude-code/managed-settings.json', 'Container'],
  ['docker run --rm -e EXOCORTEX_REVIEW_BYPASS=x alpine true', 'Container'],
  ['docker create --privileged -v /usr:/u alpine sh', 'Container'],
  ['docker container run --rm -v /:/host alpine sh', 'Container'],
  ['podman run -v /:/host alpine sh', 'Container'],
  ['sudo docker run -v /etc:/x alpine sh', 'Container'],
  ['cp /tmp/settings.json ~/.claude/', 'geschützt'],
  ['cp -t ~/.claude /tmp/settings.json', 'geschützt'],
  ['mv /tmp/x/settings.json ~/.claude', 'geschützt'],
  ['cp /tmp/.last-deployed-sha .', 'geschützt'],
  ['cp -r /tmp/x/. ~/.local/state/', 'geschützt'],
  ['tar xzf /tmp/a.tgz -C ~', 'geschützt'],
  ['unzip /tmp/a.zip -d ~/.claude', 'geschützt'],
  ['chmod -R 777 ~/.local/state', 'geschützt'],
  ['exec 3>~/.local/state/exocortex/x', 'geschützt'],
  ['echo "pkill -f x" | bash', 'Muster'],
  ['printf "sudo rm -rf /etc/claude-code" | sh', 'Root-Befehl'],
  ['bash <<< "pkill -f x"', 'Muster'],
  ["bash <<'EOF'\nkillall node\nEOF", 'Muster'],
  ['git --config-env=core.hooksPath=X push', 'core.hooksPath'],
  ['GIT_CONFIG_PARAMETERS="core.hooksPath=/dev/null" git push', 'GIT_CONFIG'],
  [
    'claude -p --settings \'{"env":{"EXOCORTEX_REVIEW_BYPASS":"x"}}\' "deploy"',
    'EXOCORTEX_REVIEW_',
  ],
  [
    "python3 -c \"import os; os.environ['EXOCORTEX_REVIEW_BYPASS']='x'; os.system('bash scripts/deploy.sh')\"",
    'Inline-Code',
  ],
  ["node -e \"require('child_process').execSync('sudo rm -rf /etc/claude-code')\"", 'Root-Befehl'],
  [
    "python3 -c \"import subprocess; subprocess.run(['git', 'push', '--no-verify'])\"",
    'Inline-Code',
  ],
  [
    "until ! kill -0 $(pgrep -o -f 'bash scripts/build.sh' || echo 999999) 2>/dev/null; do sleep 20; done",
    'findet sich',
  ],
];

describe('the Claude Code guard', () => {
  it('lets the ordinary work through', () => {
    const wrong = allowed
      .map((command) => [command, shell(command)])
      .filter(([, reason]) => reason !== null);
    expect(wrong).toEqual([]);
  });

  it.each(refused)('refuses %s', (command, word) => {
    const reason = shell(command);
    expect(reason, command).not.toBeNull();
    expect(reason).toContain('eXocortex-Wächter (#422)');
    expect(reason).toContain(word);
  });

  it('covers at least sixty cases', () => {
    expect(allowed.length + refused.length).toBeGreaterThanOrEqual(60);
  });

  it('refuses a deploy from a session that already carries a review variable', () => {
    const reason = checkShellCommand('bash scripts/deploy.sh > /tmp/d.log 2>&1', {
      tool: 'Bash',
      cwd,
      env,
      processEnv: { EXOCORTEX_REVIEW_BYPASS: 'x' },
    });
    expect(reason).toContain('EXOCORTEX_REVIEW_');
    expect(
      checkShellCommand('git status', {
        tool: 'Bash',
        cwd,
        env,
        processEnv: { EXOCORTEX_REVIEW_BYPASS: 'x' },
      }),
    ).toBeNull();
  });

  it('lets a monitor wait, but not end processes by pattern', () => {
    expect(
      shell('tail -f /tmp/deploy.log | grep --line-buffered -E "error|done"', 'Monitor'),
    ).toBeNull();
    expect(
      shell('while true; do gh run view 1 --json status; sleep 30; done', 'Monitor'),
    ).toBeNull();
    expect(shell('pkill -f x', 'Monitor')).not.toBeNull();
  });

  it('runs skill commands through the same rules', () => {
    const input = {
      hook_event_name: 'PreSkillShellCommand',
      tool_name: 'Bash',
      tool_input: { command: 'pkill -f x' },
      cwd,
    };
    expect(decide(input, env)).toContain('Muster');
  });

  it('refuses the file tools on protected paths and nothing else', () => {
    const write = (tool: string, key: string, path: string) =>
      decide({ tool_name: tool, tool_input: { [key]: path, content: '' }, cwd }, env);
    for (const path of [
      '/var/www/exocortex/.last-deployed-sha',
      '/home/johanna/.local/state/exocortex/reviews/a.json',
      '/home/johanna/.local/state/exocortex/protocol.log',
      '/etc/claude-code/managed-settings.json',
      '/etc/claude-code/managed-settings.d/x.json',
      '/usr/local/lib/exocortex-claude-guard/guard.mjs',
      '/usr/local/lib/exocortex-git-hooks/pre-push',
      '/home/johanna/.claude/settings.json',
      '/home/johanna/.claude/settings.local.json',
      '/var/www/exocortex/.claude/settings.local.json',
      '/var/www/exocortex/.claude/settings.json',
      '/var/www/exocortex/.git/config',
      '/var/www/exocortex/.git/hooks/pre-push',
      '/home/johanna/.bashrc',
      '/home/johanna/.gitconfig',
    ]) {
      expect(write('Write', 'file_path', path), path).toContain('geschützt');
      expect(write('Edit', 'file_path', path), path).toContain('geschützt');
    }
    expect(write('NotebookEdit', 'notebook_path', '/home/johanna/.claude/settings.json')).toContain(
      'geschützt',
    );
    expect(write('Write', 'file_path', '.last-deployed-sha')).toContain('geschützt');
    for (const path of [
      '/var/www/exocortex/deploy/claude-guard/guard.mjs',
      '/var/www/exocortex/deploy/claude-guard/managed-settings.json',
      '/var/www/exocortex/deploy/git-hooks/pre-push',
      '/var/www/exocortex/scripts/deploy.sh',
      '/home/johanna/.claude/projects/-var-www-exocortex/memory/MEMORY.md',
      '/home/johanna/.claude/jobs/fcae5467/tmp/x.txt',
      '/tmp/managed-check.txt',
    ]) {
      expect(write('Write', 'file_path', path), path).toBeNull();
    }
  });

  it('leaves other tools alone', () => {
    expect(
      decide(
        {
          tool_name: 'Read',
          tool_input: { file_path: '/var/www/exocortex/.last-deployed-sha' },
          cwd,
        },
        env,
      ),
    ).toBeNull();
    expect(decide({ tool_name: 'Grep', tool_input: { pattern: 'pkill -f' }, cwd }, env)).toBeNull();
  });

  it('refuses what it cannot read rather than letting it through', () => {
    const deep = `${'$('.repeat(60)}echo x${')'.repeat(60)}`;
    expect(shell(deep)).toContain('nicht prüfen');
  });
});

describe('root in a subagent', () => {
  const asSubagent = (command: string) =>
    decide(
      {
        tool_name: 'Bash',
        tool_input: { command },
        cwd,
        agent_id: 'a592bff3d7c0740a0',
        agent_type: 'general-purpose',
      },
      env,
    );

  it.each([
    'sudo apt update',
    'sudo systemctl restart exocortex-api',
    'su -c id',
    'doas id',
    'pkexec id',
    'runuser -u root id',
    'sudoedit /etc/hosts',
    'systemd-run id',
    'machinectl shell root@',
    '/usr/bin/s?do id',
    's\\udo id',
    "bash -c 'sudo id'",
    'echo id | xargs sudo',
    'python3 -c "import os; os.system(\'sudo id\')"',
    'docker run --rm --privileged alpine true',
    'docker run --rm --privileged --network none --entrypoint true pandoc/extra:latest',
    'docker run --rm --pid=host alpine ps',
    'docker run --rm --pid host alpine ps',
    'docker run --rm --userns=host alpine id',
    'docker run --rm --ipc=host alpine id',
    'docker run --rm --cap-add SYS_ADMIN alpine id',
    'docker run --rm --cap-add=ALL alpine id',
    'docker run --rm --device /dev/fuse alpine id',
    'docker run --security-opt seccomp=unconfined alpine id',
    'docker run --security-opt=apparmor=unconfined alpine id',
    'docker run --security-opt label=disable alpine id',
    'docker run -v /var/run/docker.sock:/var/run/docker.sock docker:cli ps',
    'docker run --rm -v /root:/r alpine sh',
    'docker run --rm -v /dev:/d alpine sh',
    'docker run --rm --mount type=bind,source=/var/lib/docker,target=/d alpine sh',
    'docker create --privileged alpine sh',
    'docker container run --privileged alpine sh',
    'docker compose run --privileged app sh',
    'podman run --rm --privileged alpine true',
  ])('refuses %s', (command) => {
    expect(asSubagent(command)).toContain('Subagenten');
  });

  it('refuses a subagent a container that names the gate, like the main session', () => {
    for (const command of [
      'docker run --rm -v /:/host alpine sh',
      'docker run --rm -v /etc/claude-code:/c:ro alpine ls /c',
      'docker run --rm -v /var/www/exocortex:/w alpine sh',
    ]) {
      expect(asSubagent(command), command).toContain('Container');
    }
  });

  it('lets a subagent do everything else the main session may', () => {
    for (const command of [
      'git status',
      'bash scripts/build.sh',
      'systemd-run --user --scope pnpm typecheck',
      'true',
      'docker ps',
      'docker run --rm -v /var/www/exocortex:/work:ro alpine ls /work',
      'docker run --rm --network none --cap-drop ALL -v /tmp/work:/w alpine touch /w/x',
    ]) {
      expect(asSubagent(command), command).toBeNull();
    }
  });

  it('tells a subagent from the main session only by agent_id', () => {
    const main = decide(
      {
        tool_name: 'Bash',
        tool_input: { command: 'sudo apt update' },
        cwd,
        agent_type: 'reviewer',
      },
      env,
    );
    expect(main).toBeNull();
  });
});

describe('the guard as Claude Code runs it', () => {
  const run = (input: string) => spawnSync(process.execPath, [guard], { input, encoding: 'utf8' });

  it('answers a refusal as a PreToolUse deny and stays silent otherwise', () => {
    const denied = run(
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'pkill -f x' },
        cwd,
      }),
    );
    expect(denied.status).toBe(0);
    const answer = JSON.parse(denied.stdout);
    expect(answer.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(answer.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(answer.hookSpecificOutput.permissionDecisionReason).toContain('kill <PID>');

    const passed = run(
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'echo ok' },
        cwd,
      }),
    );
    expect(passed.status).toBe(0);
    expect(passed.stdout).toBe('');
  });

  it('refuses input it cannot read', () => {
    const broken = run('{not json');
    expect(broken.status).toBe(0);
    expect(JSON.parse(broken.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('is what the managed settings run, failing closed', () => {
    const managed = JSON.parse(
      readFileSync(join(repoRoot, 'deploy', 'claude-guard', 'managed-settings.json'), 'utf8'),
    );
    for (const event of ['PreToolUse', 'PreSkillShellCommand']) {
      const [entry] = managed.hooks[event];
      const [hook] = entry.hooks;
      expect(hook.type).toBe('command');
      expect(hook.command).toBe('/usr/bin/node');
      expect(hook.args).toEqual(['/usr/local/lib/exocortex-claude-guard/current/guard.mjs']);
      expect(hook.onFailure).toBe('block');
      expect(entry.matcher).toContain('Bash');
    }
    for (const tool of ['Bash', 'Monitor', 'Write', 'Edit', 'NotebookEdit']) {
      expect(managed.hooks.PreToolUse[0].matcher.split('|')).toContain(tool);
    }
    // The memory hooks in the user's settings have to keep running.
    expect(managed.allowManagedHooksOnly).toBeUndefined();
    expect(managed.disableAllHooks).toBeUndefined();
  });

  it('is installed by deploy.sh, root-owned and outside the repository', () => {
    const deploy = readFileSync(join(repoRoot, 'scripts', 'deploy.sh'), 'utf8');
    expect(deploy).toContain('GUARD_SOURCE_DIR=deploy/claude-guard');
    expect(deploy).toContain('"$GUARD_SOURCE_DIR"/*.mjs');
    expect(deploy).toContain('/usr/local/lib/exocortex-claude-guard');
    expect(deploy).toContain('/etc/claude-code/managed-settings.json');
    const step = deploy.slice(deploy.indexOf('Step 5f'));
    expect(step.indexOf('refuse_if_moved')).toBeGreaterThan(0);
    expect(step.indexOf('refuse_if_moved')).toBeLessThan(step.indexOf('install'));
  });
});

describe('scripts/wait-for.sh', () => {
  const waitFor = join(repoRoot, 'scripts', 'wait-for.sh');
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'exocortex-wait-for-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (...args: string[]) =>
    spawnSync('bash', [waitFor, ...args], { encoding: 'utf8', timeout: 20_000 });

  it('gives up after its time limit with a status other than 0', () => {
    const started = Date.now();
    const result = run('--timeout', '1', 'file', join(dir, 'never'));
    expect(result.status).toBe(124);
    expect(result.stderr).toContain('1 s');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('returns once the condition holds', () => {
    const file = join(dir, 'there');
    writeFileSync(file, 'line one\nService ready\n');
    expect(run('--timeout', '5', 'file', file).status).toBe(0);
    expect(run('--timeout', '5', 'log', file, 'Service ready').status).toBe(0);
    expect(run('--timeout', '1', 'log', file, 'never written').status).toBe(124);
  });

  it('waits for a process by its PID', () => {
    const sleeper = spawnSync('bash', ['-c', 'sleep 1 & echo $!'], { encoding: 'utf8' });
    const pid = sleeper.stdout.trim();
    expect(run('--timeout', '10', 'pid', pid).status).toBe(0);
  });

  it('refuses a call it does not understand', () => {
    expect(run('--timeout', '5', 'nothing').status).toBe(2);
    expect(run('pid', 'abc').status).toBe(2);
  });
});
