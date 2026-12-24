# Running eXocortex on a server of your own

This directory holds what a server needs beside the code: templates for nginx
and systemd, the container broker's units, optional services and the backup
scripts. Nothing in it names a particular host. The files under `nginx/` and
`systemd/` are templates; `scripts/render-deploy.mjs` fills in the repository's
place, the account that owns it and the host name out of `APP_URL`.

How the maintainers roll out their own installation, with a review of every
change and a push order, is `docs/release-pipeline.md`. A server of your own
needs none of it.

## What you need

- A Linux server with systemd, nginx, Docker with the Compose plugin, and
  Certbot with its nginx plugin. 8 GB of memory is enough to run it; the build
  wants about 5 GB of them for some minutes.
- Node.js 24 as `/usr/bin/node`, and `corepack enable` for pnpm.
- A host name that points at the server, and ports 80 and 443 open.
- An account that is not root, in the group `docker`, that owns the
  repository.
- An SMTP relay. Without one nobody receives an invitation or a new password.
- For the built-in AI an OpenRouter key. Everything else works without it.

Put the repository somewhere like `/srv/exocortex`, never under `/home`,
`/root`, `/run` or `/tmp`: the units hide those directories from the
application, and the renderer refuses them.

## Initial setup

1. Get the code and write the configuration.

   ```bash
   git clone https://github.com/HannaPanda/exocortex.git /srv/exocortex
   cd /srv/exocortex
   pnpm install --frozen-lockfile
   cp .env.example .env && chmod 600 .env
   ln -s ../../.env apps/web/.env
   ln -s ../../.env packages/database/.env
   ```

   "Configuration" below lists the lines of `.env` a server has to change.

2. Start the databases and storage, then build.

   ```bash
   pnpm infra:up
   bash scripts/build.sh --skip-checks     # needs a clean working tree
   pnpm db:migrate
   pnpm --filter @exocortex/database db:seed:ai-models
   ln -sfn .next apps/web/.next-live       # the build the web unit serves
   ```

   Do not run `pnpm db:seed` here. It creates two sample accounts.

3. Install the container broker, the only process that may reach Docker
   (ADR-081).

   ```bash
   sudo useradd --system --user-group --no-create-home --home-dir /nonexistent \
     --shell /usr/sbin/nologin exocortex-sandbox
   sudo install -d -m 0755 /usr/local/lib/exocortex-sandbox
   sudo install -m 0644 packages/sandbox/dist/*.js /usr/local/lib/exocortex-sandbox/
   ```

4. Fill in the templates and install the units.

   ```bash
   node scripts/render-deploy.mjs --show            # what will be filled in
   node scripts/render-deploy.mjs --out /tmp/exocortex-deploy
   cd /tmp/exocortex-deploy/systemd
   sudo install -m 0644 exocortex-{api,collaboration,worker,web,sandbox}.service \
     exocortex-sandbox.socket /etc/systemd/system/
   cd /srv/exocortex
   sudo systemctl daemon-reload
   sudo systemctl enable --now exocortex-sandbox.socket exocortex-sandbox \
     exocortex-api exocortex-collaboration exocortex-worker exocortex-web
   curl -s http://127.0.0.1:3211/health/ready
   ```

5. Get the certificate first, because the nginx configuration names its files.
   Leave out the `www` name if you have none.

   ```bash
   sudo certbot certonly --nginx -d wiki.example.org -d www.wiki.example.org
   sudo install -m 0644 /tmp/exocortex-deploy/nginx/exocortex.conf /etc/nginx/sites-available/exocortex
   sudo ln -sfn /etc/nginx/sites-available/exocortex /etc/nginx/sites-enabled/exocortex
   sudo nginx -t && sudo systemctl reload nginx
   ```

6. Create your account and make it the administrator.

   ```bash
   pnpm db:provision-user --email you@example.org --name You --workspace "My workspace" --role OWNER
   docker exec exocortex-postgres psql -U exocortex -d exocortex \
     -c "UPDATE \"user\" SET role='ADMIN' WHERE email='you@example.org';"
   ```

   The password is printed once. Everything after that is in the browser, under
   `/admin`; `docs/admin.md` explains each setting.

## Updating

```bash
cd /srv/exocortex
git pull --ff-only
sudo systemctl stop exocortex-web                # it serves the directory the build rewrites
bash scripts/build.sh --skip-checks
pnpm db:migrate
pnpm --filter @exocortex/database db:seed:ai-models
```

Then repeat step 3 without `useradd` and step 4 with `sudo systemctl restart`
for all five services, and step 5 without Certbot. Make a backup before the
migrations: they only go forward. Never use `prisma migrate dev` against a
database in use: it offers to reset it.

## Configuration

All four services read the repository's `.env` through `@exocortex/config`
(`WorkingDirectory` is inside the repository). The lines a server changes:

```env
NODE_ENV=production
APP_URL=https://wiki.example.org
BETTER_AUTH_URL=https://wiki.example.org
PUBLIC_API_URL=https://wiki.example.org
PUBLIC_COLLABORATION_URL=wss://wiki.example.org/collab

# Internal base URL for server-to-server calls: the worker's AI tool loop and
# the MCP server reach the API through it. nginx is bypassed
# on purpose -- this never leaves the loopback interface.
API_URL=http://127.0.0.1:3211

# The API's address for the collaboration server's private write endpoint
# (ADR-016): a write that did not come from the editor is pushed into the open
# editing session through it, so the change appears live and the session cannot
# autosave over it. `/internal/` is deliberately absent from the nginx
# configuration and the process binds 127.0.0.1 only; never publish it.
COLLABORATION_INTERNAL_URL=http://127.0.0.1:3212

# Shared secret for short-lived `exos_` service tokens, which the API accepts as
# bearer credentials resolving to the acting user. Two processes mint them: the
# worker, once per AI run, and the API itself, once per MCP request from a
# client that authenticated with OAuth and therefore holds no `exo_` token.
# Optional, but the cost of leaving it out is now larger: the built-in AI runs
# without tools, and `/api/mcp` refuses every OAuth client (an `exo_` token
# still works). Generate with `openssl rand -hex 32`.
SERVICE_TOKEN_SECRET=<64 hex characters>
SERVICE_TOKEN_TTL_SECONDS=300

# Sessions and collaboration tickets: two different values, each from
# `openssl rand -hex 32`.
BETTER_AUTH_SECRET=<64 hex characters>
COLLABORATION_TICKET_SECRET=<64 hex characters>

# Encrypts the keys and calendar passwords people store; losing it loses them
# all. Another format: `openssl rand -base64 32`.
CREDENTIAL_ENCRYPTION_KEY=<44 base64 characters>

# The relay mail goes through, and the sender it accepts.
SMTP_HOST=smtp.example.org
SMTP_PORT=587
SMTP_USER=…
SMTP_PASSWORD=…
SMTP_FROM=eXocortex <notifications@example.org>

# The built-in AI. Empty means the offline mock.
OPENROUTER_API_KEY=…
```

Change the example passwords of PostgreSQL and the object storage as well, before
`pnpm infra:up` creates them.

`apps/web/.env` is a symlink to the same file, because Next.js only reads env files
from its own project directory and the `PUBLIC_*` values are baked into the browser
bundle at build time. `packages/database/.env` is a symlink to it as well, so
there is exactly one file to edit.

Everything that is a preference rather than a secret now lives in the `setting`
table and overrides the environment at runtime (ADR-013). The `.env` file stays
the bootstrap fallback, so all four units boot with an empty `setting` table.
See `docs/admin.md` for the full key list.

## Topology

```text
Internet ──► nginx :443 (TLS)
               ├─ /                → 127.0.0.1:3210   exocortex-web
               ├─ /api/, /docs     → 127.0.0.1:3211   exocortex-api
               ├─ /realtime  (ws)  → 127.0.0.1:3211   exocortex-api
               ├─ /collab    (ws)  → 127.0.0.1:3212   exocortex-collaboration
               ├─ /.well-known/oauth-*  → 127.0.0.1:3211 (one rewritten, one not)
               └─ /health/         → 127.0.0.1:3211

Docker (127.0.0.1 only): PostgreSQL 5433 · Redis 6380 · MinIO 9110/9111 · Mailpit 1026/8026
Docker (127.0.0.1 only, web research): SearXNG 8090 · Steel 3000 (your own, optional) · stealth-fetch 8092
Docker (per job, no network, fed by a pipe): render and project builds
               ▲ started only by exocortex-sandbox, asked over /run/exocortex-sandbox/broker.sock
```

Nothing except nginx listens on a public interface.

The last line is not a long-running container. One is started per render job
and per project build, gets the input through a pipe and hands the artifact back
the same way: no bind mounts, no network, gone when the job ends (ADR-026,
ADR-027). Which image it uses is the `render.image` and `projects.image`
settings; `deploy/render-image` builds the one they can point at.
The image has to be on the machine already: nothing pulls one (`--pull=never`),
so `docker pull` or `docker build` is the operator's step.

The worker does not start that container itself (issue #183, ADR-081). The
account the four units run as is in the `docker` group, and reaching the Docker
socket is root on the server, so all four units hide it
(`InaccessiblePaths=`). A build is a request to **`exocortex-sandbox`** instead:
a small broker running as its own system user `exocortex-sandbox` (member of
`docker`, no login, no home) that accepts a profile, an image and a script and
chooses every `docker run` flag itself (`packages/sandbox/src/policy.ts`). It
listens on `/run/exocortex-sandbox/broker.sock`, which
`exocortex-sandbox.socket` owns: `exocortex-sandbox:<owner of the repository>`, mode 0660, so the
units running as that account may connect and nobody else may. The broker runs
from a root-owned copy of `packages/sandbox/dist` in
`/usr/local/lib/exocortex-sandbox`, never from the repository, so the code
holding the socket is never the copy a developer is editing.

The four units cannot write the repository either (issue #184, ADR-082):
`ProtectSystem=strict` without any `ReadWritePaths` makes the whole file
system read-only to them, apart from their private `/tmp`. The repository is
what `deploy.sh` runs and installs with sudo, so a unit that could edit it
would reach root at the next deploy. Nothing in the four writes there at run
time; a feature that needs to has to get its own directory outside the
repository, never a `ReadWritePaths` back into it.

The same broker runs the Python the assistant wrote (issue #209, ADR-144), in a
profile whose image, command and limits are the broker's alone.
`journalctl -u exocortex-sandbox` has one JSON line per build or program (`sandbox.run`
with profile, image, exit code and duration) and one per refusal.

The two web-research back ends are outbound only and are never reached from the
internet: `apps/api` calls them over loopback, and nginx has no location for
either (ADR-033). SearXNG is this repository's own compose service
(`docker compose up -d searxng`, configuration in `deploy/searxng/settings.yml`).
Steel is not part of this repository: run its own container
(`ghcr.io/steel-dev/steel-browser`) on loopback. eXocortex only ever calls
`POST /v1/scrape`. Both addresses go into `.env` as `SEARXNG_BASE_URL` and
`STEEL_BASE_URL`; without them there is no web research and nothing else is
missing.

One consequence worth stating plainly, because it is invisible from the edge:
Steel fetches from **inside** the server, so nginx and fail2ban never see those
requests. The address check in `packages/ai/src/public-address.ts` refuses a
URL whose resolved addresses are not public, but Steel resolves the name a
second time itself. So put it alone on a Docker bridge of its own, and let the
firewall enforce the same thing on the socket: a rule in the chain
`DOCKER-USER` that drops every new connection from that bridge to a private,
loopback, link-local or CGNAT address, and one that denies the bridge the host
itself.

The stealth fetch service (issue #407, ADR-130) is the second browser web
research may use, for pages that answer Steel with a bot check. It is this
repository's own image (`deploy/stealth-fetch`), started with
`docker compose build stealth-fetch && docker compose up -d stealth-fetch`
(compose profile `stealth`, so `pnpm infra:up` leaves it alone) and reached by
the API at `STEALTH_FETCH_BASE_URL` on loopback only. The container keeps
nothing: read-only root, a tmpfs for the one directory each request gets and
loses, no volume, no capabilities, 1 GiB of memory, one browser at a time.
It gets the same arrangement as Steel, on its own bridge: the compose network
`exocortex-stealth-fetch` is the bridge `br-stealth` (172.30.1.0/24), nothing
else joins it, `DOCKER-USER` in `/etc/ufw/after.rules` drops every new
connection from it to a private, loopback, link-local or CGNAT address, and
`ufw deny in on br-stealth` keeps it off the host. Inside, every connection the
browser opens goes through a guard proxy that dials public addresses only, so
the firewall is the second layer there rather than the only one. The bridge
carries no IPv6. After a rebuild, `docker compose up -d stealth-fetch`
replaces the container; `curl 127.0.0.1:8092/health` says whether it is up.

There is no HTTP basic auth in front of the application: its own
authentication is the gate, which is what it is designed to be.
`/.well-known/acme-challenge/` is served from disk so certificate renewal keeps
working, and `/health/` reaches the API without a session so monitoring can
probe it.

The two `/.well-known/oauth-*` locations are OAuth discovery for remote MCP
clients ([ADR-018](../docs/adr/ADR-018-remote-mcp-over-http.md)). They must
answer at the origin root, which is where a client looks and is not negotiable.
The two are handled differently because the library answers them differently:
the authorization-server document is a route under Better Auth's base path, so
nginx rewrites onto it, while the protected-resource document is served by a
request hook in `@better-auth/mcp` that matches the real path, so that one is
proxied untouched. Rewriting it would hide the path the hook looks for. The
trailing `(?:/.*)?` in the location regex is deliberate: a client that found the
endpoint at `/api/mcp` asks for
`/.well-known/oauth-authorization-server/api/mcp` before it asks for the bare
path.

## Files

| File                                                         | What it is                                                                                   |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `nginx/exocortex.conf`                                       | template: the reverse proxy with TLS                                                         |
| `systemd/exocortex-web.service`                              | template: the Next.js frontend, port 3210                                                    |
| `systemd/exocortex-api.service`                              | template: the REST API, port 3211                                                            |
| `systemd/exocortex-collaboration.service`                    | template: the collaboration server, port 3212                                                |
| `systemd/exocortex-worker.service`                           | template: background jobs, no port                                                           |
| `systemd/exocortex-sandbox.{socket,service}`                 | template: the container broker, see Topology                                                 |
| `systemd/exocortex-backup.{service,timer}`                   | template, optional: an encrypted snapshot every six hours, see Backups                       |
| `systemd/exocortex-backup-verify.{service,timer}`            | template, optional: the weekly restore test                                                  |
| `systemd/exocortex-backup-alert@.service`                    | template, optional: `OnFailure` of the two above                                             |
| `render-image/Dockerfile`                                    | built by hand into the image the setting `render.image` names                                |
| `stealth-fetch/Dockerfile`                                   | optional, built by `docker compose build stealth-fetch`, see Topology                        |
| `searxng/settings.yml`                                       | configuration of the optional search service                                                 |
| `fail2ban/`                                                  | optional, see "Brute-force protection"                                                       |
| `notify-lib.sh`                                              | lets a script on the server send you a message through your own installation                 |
| `ci-status.sh`, `systemd/exocortex-ci-watch.{service,timer}` | development of eXocortex itself: every half hour, says when the CI on master turns red       |
| `playwright-image/`, `claude-guard/`, `git-hooks/`           | development of eXocortex itself, see `docs/release-pipeline.md`; a server does not need them |

## Adding a person

Self-registration is off and there is no admin endpoint that creates users, so
accounts are handed out rather than requested:

```bash
pnpm db:provision-user --email someone@example.com --name Alex \
  --workspace "Alex' Arbeitsbereich" --role OWNER
```

That creates the account, a workspace of their own, and their membership of it.
The password is generated and printed once, stored nowhere else and never
mailed: pass it on over a channel you trust, and let them change it through
"Passwort vergessen", which reaches a real mailbox.

`--workspace-of <slug>` adds someone to a workspace that already exists instead
of creating one. The script refuses an email that already has an account, so
running it twice cannot quietly reset somebody's password.

Workspaces are isolated by membership alone: a person who is not a member gets
403, in both directions, and the deployment-wide admin area needs `User.role`
`ADMIN`, which this script never grants.

## Brute-force protection

`fail2ban/` holds three jails, all reading `/var/log/nginx/`. Copy `filter.d/` and
`jail.d/` to `/etc/fail2ban/`.

- `nginx-http-auth` and `nginx-botsearch` watch the error log: HTTP basic auth
  failures and scanners probing
  for paths that do not exist.
- `exocortex-auth` watches the **access** log for repeated `401`/`429` answers to
  `/api/auth/sign-in/email` and the password-reset endpoints. This is the one
  that matters, because the other two see nothing of eXocortex: Better Auth's per-IP limit slows an
  attacker to ten guesses a minute but never stops them.

The application log is deliberately not the source. pino writes structured JSON
to the journal and does not record the client address, so there would be nothing
to ban; nginx knows the real address and writes it as the first field.

`ignoreip` covers loopback and the Docker bridges. Add the addresses your own
automations come from, so a ban never lands on them. After changing either file:

```bash
sudo fail2ban-client -t                      # validate
sudo systemctl restart fail2ban
sudo fail2ban-client status exocortex-auth   # confirm the jail is live
```

To check a filter against real traffic before trusting it:

```bash
sudo fail2ban-regex /var/log/nginx/access.log /etc/fail2ban/filter.d/exocortex-auth.conf
```

On Debian and Ubuntu fail2ban bans through **nftables**, not iptables
(`jail.d/defaults-debian.conf` sets `banaction = nftables`). Looking for an
`f2b-*` chain in `iptables -L` finds nothing and proves nothing; the rules live
in `nft list table inet f2b-table`.

### The Telegram channel

A Telegram bot as a way into the chat (issue #211, ADR-134) and a channel for
notifications (ADR-135). Three lines in `.env`:

| Variable                  | Read by    | What it is                                                                                         |
| ------------------------- | ---------- | -------------------------------------------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | the worker | The bot's token from @BotFather. The only process that sends; the API never reads it.              |
| `TELEGRAM_WEBHOOK_SECRET` | the API    | What Telegram sends back in `X-Telegram-Bot-Api-Secret-Token`. Generated once, not from the token. |
| `TELEGRAM_BOT_USERNAME`   | the API    | The bot's user name, only for the `t.me` link on the pairing screen.                               |
| `TELEGRAM_API_BASE_URL`   | the worker | Usually empty. Only for a self-hosted Bot API server; the security lab points it at its stand-in.  |

Empty means off: the webhook answers 404, nothing can be linked, and every
delivery ends as `channel_unconfigured`. The webhook is
`POST /api/channels/telegram/webhook` on the public vhost, which needs no route of its own; the API caps its body at 64 KiB and
throttles it per address. The worker reaches `api.telegram.org` the same
way it reaches OpenRouter.

After a deploy that changed the address or the secret, tell Telegram:

```bash
node scripts/telegram-webhook.mjs set    # setWebhook: private messages only, pending updates dropped
node scripts/telegram-webhook.mjs info   # url, pending_update_count, last error; never the token
```

The Bot API carries the token in its request path, so never paste a request
address anywhere; the script and the worker print none, and the logger cuts
token-shaped values out of every line (`scrubSecretValues`). After
changing the token restart the worker; after changing the secret restart the API
and run `set`.

What reaches a linked chat besides the answers is the person's choice under
Einstellungen → Benachrichtigungen, section "Über Telegram"
(`docs/notifications.md`): questions and approvals waiting for them by default,
finished chats, calendar reminders and, for admins, operational notices when
switched on, and messages one's own token or agent sends (`AGENT`, on by
default). A notice is a title and a link, never a page's text. While a run
asked over Telegram works, the chat shows "typing...".

## Operations

```bash
sudo systemctl status  exocortex-api
sudo journalctl -u exocortex-worker -f          # structured JSON logs
curl -s https://wiki.example.org/health/ready      # no credentials needed
docker compose ps                               # in the repository
```

Readiness reports each dependency individually:

```json
{ "status": "ok", "checks": { "database": "ok", "redis": "ok", "objectStorage": "ok" } }
```

and answers `503` when any of them is down.

## Backups

Losing PostgreSQL loses documents. Losing the object storage loses attachments
but not documents. Both are covered by `deploy/backup-to-mega.sh`, which runs
every six hours from `exocortex-backup.timer` and writes one folder per run to MEGA under
`/Backups/exocortex/<UTC-Zeitstempel>/`. MEGA is
what the maintainers use, through `megacmd`, signed in as the account that owns the
repository; `deploy/backup-lib.sh` holds every call to it (`mega-*`), so another
store is a change to that file. Set it up:

```bash
sudo install -d /etc/exocortex
openssl rand -base64 48 | sudo tee /etc/exocortex/backup-passphrase >/dev/null
sudo chown root:"$USER" /etc/exocortex/backup-passphrase && sudo chmod 640 /etc/exocortex/backup-passphrase
sudo install -d -o "$USER" /var/backups/exocortex
cd /tmp/exocortex-deploy/systemd   # from scripts/render-deploy.mjs
sudo install -m 0644 exocortex-backup* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now exocortex-backup.timer exocortex-backup-verify.timer
```

One eXocortex snapshot holds:

| File                        | Contents                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `database.dump.gpg`         | `pg_dump -Fc` of the whole database, including the canonical `yjsState` blobs, every snapshot, the memory workspace, accounts and API tokens                                   |
| `objects-index.tsv.gpg`     | every object of the bucket `S3_*` names at that moment (key, size, etag) and the increment part that holds it, see below                                                       |
| `config.tar.gz.gpg`         | `.env`, the systemd units, the nginx site, `~/.claude/exocortex-memory.json`                                                                                                   |
| `deletion-register.tsv.gpg` | the register of deleted accounts: SHA-256 of each id and when it went, merged with the plain copy `/var/backups/exocortex/deletion-register.tsv` (issue #150 stage 3, ADR-132) |
| `MANIFEST.txt`              | sizes, SHA-256 sums, versions, git commit — plain text, readable without the passphrase                                                                                        |

The database is dumped whole on every run; the objects are not (issue #272,
step 2, since 2026-12-10). A run lists the bucket (`mc ls --json`), compares
key, size and etag with the index of the previous snapshot and uploads only
what is new or changed, as an increment of its own. Objects under
`account-exports/` are skipped: a personal data export is a derived copy that
expires after a week (issue #150, ADR-128), and an increment would keep it for
the backup's six months instead:

```
/Backups/exocortex-objects/<UTC-Zeitstempel>/
  part-0001.tar.gz.gpg   new or changed objects, one file per key, cut at
  part-0002.tar.gz.gpg   BACKUP_OBJECT_PART_BYTES (1 GiB)
  MANIFEST.txt           SHA-256 of every part, uploaded last
```

Every snapshot names the increments it needs in its `MANIFEST.txt`
(`increments:`), and an increment is deleted only once no snapshot left on MEGA
names it, so each retained snapshot restores the bucket as it was, files
deleted since included. A snapshot whose manifest cannot be read keeps every
increment. The run works one part at a time (download, pack, encrypt, upload,
delete), so this disk never holds more than about one part and no copy of the
bucket stays behind. What the next run compares against is
`/var/backups/exocortex/objects-state/index.tsv`, written only after a
successful publish; without it (first run, rebuilt host) the run fetches the
index of the newest snapshot from MEGA, and only when there is none either
does it upload the whole bucket as a new base. An object deleted between the
listing and its download is left out of the index; one that exists but cannot
be read fails the run. Two runs never share a stamp: a run that starts in the
minute the previous one started in waits for the next.

A run refuses to publish a snapshot whose bucket listing came
back empty while the database lists attachments: that is a wrong bucket or
wrong keys, not an empty deployment.

Everything is encrypted with GPG (symmetric, AES256) with the passphrase in
`/etc/exocortex/backup-passphrase`. **Keep a copy of it somewhere that is not this
server, or a dead machine takes the key with it.**

Retention is pruned on every run and the buckets overlap: the last 8 snapshots,
the newest of each of the last 14 days, of the last 8 weeks and of the last 6
months. That settles at roughly 29 snapshots of about 115 MB each (the database
dump), plus the objects once and whatever was replaced or deleted within the
retention window.

Redis is deliberately absent: it only holds BullMQ queues, which rebuild from the
outbox and the next materialization run.

The deletion register is written after the dump, so it names at least every
deletion the dump has, and it is merged with the plain copy on the host (the
union of every register this server has read), so a register that a restore
shortened is whole again in the next snapshot. It holds hashes and times, no
id, name or address, and is never pruned. A database without the table (older
than the register) adds nothing and fails nothing; a line that is not an entry
fails the run.

### Verification

`exocortex-backup-verify.timer` runs `deploy/backup-restore-test.sh` every Sunday
at 04:30 UTC. It pulls the newest snapshot back out of
MEGA (not the local copy, so the upload path is tested too), checks each file
against the manifest checksum, restores the dumps into throwaway databases and
fails unless the tables a restore needs come back populated:

- eXocortex: documents, Yjs states, workspaces, users,
- eXocortex deletion register (issue #150 stage 3): the snapshot's
  `deletion-register.tsv.gpg` names every entry of the restored database's
  `account_deletion_register`, so a restore from it can delete them again,
- eXocortex uploads (issue #272, step 2b): every `storageKey` and `previewKey`
  of a live attachment in the restored database is in the snapshot's object
  index, and every file has the `byteSize` there that the database recorded
  (no download needed for either). Then `deploy/backup-restore-objects.sh`
  streams every part the index names from MEGA and checks it twice: the part
  against the SHA-256 in its increment's manifest, and every object in it
  against the size and ETag in the index (the MD5, or for an object uploaded
  in parts the multipart ETag, recomputed from the part sizes S3 clients and
  eXocortex itself use; an object whose part size cannot be guessed is checked
  by size only, and the log counts them). The parts never land on this disk.
  Only a sample is written back into a throwaway MinIO (loopback port, removed
  with its data afterwards): the largest objects that fit into half of
  `BACKUP_VERIFY_SAMPLE_BYTES` (default 2 GiB), then the newest, then a random
  rest, at most that budget together, and each must arrive with its size. So
  the test needs about the budget in disk space (at most twice, while the last
  part's share is staged), however large the bucket, and transfers the whole
  object backup from MEGA once a week.

A failure in either unit triggers `exocortex-backup-alert@.service`, which sends
the journal tail through your own installation (`deploy/notify-lib.sh`): it posts
to `POST /api/me/notify` with the token `EXOCORTEX_HOST_NOTIFY_TOKEN` from
`.env`. Create that token under Einstellungen → Verbindungen with "Nur
Nachrichten an mich"; the message reaches its owner's devices and linked
Telegram chat. The script waits up to `BACKUP_ALERT_WAIT` seconds (90) until a
device or the chat reports it `sent`. When nothing does, for instance because
the failed backup means a failing database, it calls a second program with
`send --to telegram --subject <title> <text>`: `BACKUP_ALERT_HERMES`, by default
`~/.local/bin/hermes`. Point it at something that does not depend on
eXocortex, or have the timer's failures watched from another machine.
`deploy/backup-alert.sh --test` sends a message marked as a test along the same
path. The variable is not in `.env.example`, because no application process
reads it.

### Restoring

```bash
# 0. No backup of the half-restored state
sudo systemctl stop exocortex-backup.timer

# 1. Fetch and decrypt
mega-get /Backups/exocortex/<stamp>/database.dump.gpg .
gpg --batch --pinentry-mode loopback \
  --passphrase-file /etc/exocortex/backup-passphrase \
  --decrypt --output database.dump database.dump.gpg

# 2. Database
sudo systemctl stop exocortex-api exocortex-worker exocortex-collaboration exocortex-web
docker exec -i exocortex-postgres pg_restore -U exocortex -d exocortex \
  --clean --if-exists --no-owner < database.dump

# 3. Uploads, into the bucket the .env names: the script reads the snapshot's
#    object index and streams the increment parts it names from MEGA, one at a
#    time, checking each part and each object on the way; only the objects of
#    one part touch this disk. Overwrites and deletes nothing, so it also fills
#    the gaps of a bucket that lost only part of its objects.
deploy/backup-restore-objects.sh <stamp>

# 4. Delete again every account deleted since <stamp> (issue #150 stage 3,
#    ADR-132). The register comes from the NEWEST snapshot, not from <stamp>,
#    or from the plain copy /var/backups/exocortex/deletion-register.tsv if the
#    host survived. Migrations first, so an older dump has the table.
pnpm db:migrate
mega-get /Backups/exocortex/<newest>/deletion-register.tsv.gpg .
gpg --batch --pinentry-mode loopback \
  --passphrase-file /etc/exocortex/backup-passphrase \
  --decrypt --output deletion-register.tsv deletion-register.tsv.gpg
pnpm account-deletions:reapply deletion-register.tsv --dry-run   # counts only
pnpm account-deletions:reapply deletion-register.tsv

sudo systemctl start exocortex-collaboration exocortex-api exocortex-worker exocortex-web
sudo systemctl start exocortex-backup.timer
```

Step 4 runs the ordinary account-deletion job in its own process for every
account of the restored database whose hash the register names: objects
before rows, the same receipt, marked `reappliedAfterRestore`. It needs the
database, the bucket and Redis, never the API, so it runs before the units
start and a deleted account never gets a chance to sign in. It prints
`matched`, `deleted`, `blocked` and `failed` and exits with 2 when one is
blocked or failed; those wait under "Kontolöschungen" in `/admin/nutzer`. A
second run matches nothing. Pages and files deleted on their own are not in
the register and come back with the restore.

The parts stream through megacmd's FTP server on loopback (`mega-ftp`, one
location served for the length of one download and withdrawn again), not
`mega-cat`, which in megacmd 2.7 hands out the chunks of a file out of order,
and not webdav, which keeps what it served in a cache under `~/.megaCmd`. A
stream skips megacmd's own whole-file check, which is why every part is
compared with its manifest. The stream helpers live in `deploy/backup-objects.py`.

Restoring the database is enough to get the documents back; the attachments are
independent and can follow later. Open editing sessions must be reconnected
afterwards: the collaboration server holds a Yjs document in memory that no
longer matches the database (ADR-016).

## Object storage

Attachments, previews and rendered files live in the S3-compatible bucket the
`S3_*` variables in `.env` name. Out of the box that is the MinIO of the compose
file, on the server's own disk. Any other provider works: set `S3_ENDPOINT`,
`S3_REGION`, `S3_BUCKET`, the two keys, and `S3_FORCE_PATH_STYLE` as the provider
asks. The browser uploads files above 20 MB directly to that address, so it has
to be reachable from outside and to allow the origin in its CORS rules.

When `S3_*` names an external bucket and MinIO keeps running as the way back, set
`MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` too: the compose file falls back to
`S3_*` only when they are empty, and the next `docker compose up` would otherwise
restart MinIO under the external provider's keys.

Switching back to MinIO:

```bash
# 1. Copy what was uploaded since the switch from the bucket into MinIO, with
#    `mc` from the MinIO image: two aliases, src (external) and dst (MinIO),
#    passed as MC_HOST_src / MC_HOST_dst in the environment, never on the
#    command line.
docker run --rm --network host -e MC_HOST_src -e MC_HOST_dst -e MC_CONFIG_DIR=/tmp/mc \
  --entrypoint mc pgsty/silo:<tag from docker-compose.yml> mirror src/<bucket> dst/exocortex
# 2. Point S3_* in .env at MinIO again: S3_ENDPOINT=http://127.0.0.1:9110,
#    S3_REGION=us-east-1, S3_BUCKET=exocortex, S3_FORCE_PATH_STYLE=true and the
#    MinIO keys from MINIO_ROOT_*.
# 3. Restart the four units.
```

Switching to another provider is the same move the other way round: `mc
mirror` from the current bucket into the new one, compare both (count, sizes,
SHA-256 per object), change `S3_*`, roll out, and mirror once more for whatever
arrived between the copy and the restart. Nothing needs the old bucket to be
empty or gone.

## Before you open it to the internet

1. Read `docs/security.md` end to end.
2. Self-registration is off; people come in by invitation (`docs/admin.md`).
3. Check that nothing except nginx and SSH listens on a public address:
   `sudo ss -ltnp`.
4. Put your own contact address where `SECURITY.md` names ours.
