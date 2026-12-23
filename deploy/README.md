# Deployment

This directory contains the configuration used for the live deployment of
`exocortex.app` on this host.

## Topology

```text
Internet ──► nginx :443 (TLS)
               ├─ /                → 127.0.0.1:3210   exocortex-web
               ├─ /api/, /docs     → 127.0.0.1:3211   exocortex-api
               ├─ /realtime  (ws)  → 127.0.0.1:3211   exocortex-api
               ├─ /collab    (ws)  → 127.0.0.1:3212   exocortex-collaboration
               ├─ /.well-known/oauth-*  → 127.0.0.1:3211 (one rewritten, one not)
               └─ /health/         → 127.0.0.1:3211

Docker bridge ──► nginx 172.17.0.1:3213 (no TLS)
               └─ /api/, /health/  → 127.0.0.1:3211   exocortex-api

Docker (127.0.0.1 only): PostgreSQL 5433 · Redis 6380 · MinIO 9110/9111 (fallback since #272) · Mailpit 1026/8026
Docker (127.0.0.1 only, web research): SearXNG 8090 · Steel 3000 (shared automation stack) · stealth-fetch 8092
Docker (per job, no network, fed by a pipe): render and project builds
               ▲ started only by exocortex-sandbox, asked over /run/exocortex-sandbox/broker.sock
```

Nothing except nginx listens on a public interface.

The last line is not a long-running container. One is started per render job
and per project build, gets the input through a pipe and hands the artifact back
the same way: no bind mounts, no network, gone when the job ends (ADR-026,
ADR-027). Which image it uses is the `render.image` and `projects.image`
settings; `deploy/render-image` builds the one this deployment points them at.
The image has to be on the machine already: nothing pulls one (`--pull=never`),
so `docker pull` or `docker build` is the operator's step.

The worker does not start that container itself (issue #183, ADR-081). The
account the four units run as is in the `docker` group, and reaching the Docker
socket is root on this host, so all four units hide it
(`InaccessiblePaths=`). A build is a request to **`exocortex-sandbox`** instead:
a small broker running as its own system user `exocortex-sandbox` (member of
`docker`, no login, no home) that accepts a profile, an image and a script and
chooses every `docker run` flag itself (`packages/sandbox/src/policy.ts`). It
listens on `/run/exocortex-sandbox/broker.sock`, which
`exocortex-sandbox.socket` owns: `exocortex-sandbox:johanna`, mode 0660, so the
units running as `johanna` may connect and nobody else may. The broker runs
from a root-owned copy of `packages/sandbox/dist` in
`/usr/local/lib/exocortex-sandbox`, never from the repository, so the code
holding the socket is never the copy a developer is editing.

The four units cannot write the repository either (issue #184, ADR-082):
`ProtectSystem=strict` without any `ReadWritePaths` makes the whole file
system read-only to them, apart from their private `/tmp`. The repository is
what `deploy.sh` runs and installs with sudo, so a unit that could edit it
would reach root at the next deploy. Nothing in the four writes there at run
time; a feature that needs to has to get its own directory outside the
repository, never a `ReadWritePaths` back into it. Whether it ran:
The same broker runs the Python the assistant wrote (issue #209, ADR-144), in a
profile whose image, command and limits are the broker's alone.
`journalctl -u exocortex-sandbox` has one JSON line per build or program (`sandbox.run`
with profile, image, exit code and duration) and one per refusal.

The two web-research back ends are outbound only and are never reached from the
internet: `apps/api` calls them over loopback, and nginx has no location for
either (ADR-033). SearXNG is this repository's own compose service
(`docker compose up -d searxng`, configuration in `deploy/searxng/settings.yml`).
Steel belongs to the shared automation stack in `/opt/automation-stack` and
listens on `127.0.0.1:3000`, with its DevTools port on 9223; eXocortex only ever
calls `POST /v1/scrape`. Both addresses go into `.env` as `SEARXNG_BASE_URL` and
`STEEL_BASE_URL`.

One consequence worth stating plainly, because it is invisible from the edge:
Steel fetches from **inside** this host, so nginx and fail2ban never see those
requests. Two layers keep it on the public internet. The address check in
`packages/ai/src/public-address.ts` refuses a URL whose resolved addresses are
not public, and since 2026-10-14 the host enforces the same thing on the
socket, because Steel resolves the name a second time itself: Steel sits alone
on its own bridge (`br-steel`, `steel` network in
`/opt/automation-stack/docker-compose.yml`, which Windmill joins to keep
calling it), `DOCKER-USER` in `/etc/ufw/after.rules` drops every new
connection from that bridge to a private, loopback, link-local or CGNAT
address, and ufw denies it the host itself. Neither file is in this
repository; both say why they exist.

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

There is no HTTP basic auth in front of the application. There was one while the
deployment was private; it came off on 2026-08-09, once the things it had been
quietly covering were fixed (see `docs/security.md`). The application's own
authentication is the gate, which is what it is designed to be.

The second listener exists for automations that run in containers on this host
(the Windmill morning briefing). It predates the removal, when basic auth and a
bearer token could not share the `Authorization` header. It is kept because it
never leaves the Docker bridge and saves those callers a TLS round trip; the API
token is the real authentication either way. ufw has to let the container subnet
in:

```bash
sudo ufw allow from 172.18.0.0/16 to 172.17.0.1 port 3213 proto tcp \
  comment "Windmill -> Exocortex API (intern)"
```

## Files

| File                                               | Installed as                                                                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `nginx/exocortex.app.conf`                         | `/etc/nginx/sites-available/exocortex` (symlinked into `sites-enabled`)                                               |
| `systemd/exocortex-web.service`                    | `/etc/systemd/system/exocortex-web.service`                                                                           |
| `systemd/exocortex-api.service`                    | `/etc/systemd/system/exocortex-api.service`                                                                           |
| `systemd/exocortex-collaboration.service`          | `/etc/systemd/system/exocortex-collaboration.service`                                                                 |
| `systemd/exocortex-worker.service`                 | `/etc/systemd/system/exocortex-worker.service`                                                                        |
| `systemd/exocortex-sandbox.{socket,service}`       | `/etc/systemd/system/` — the container broker, see Topology                                                           |
| `systemd/exocortex-backup.{service,timer}`         | `/etc/systemd/system/` — encrypted snapshots to MEGA every 6 h                                                        |
| `systemd/exocortex-backup-verify.{service,timer}`  | `/etc/systemd/system/` — the weekly restore test                                                                      |
| `systemd/exocortex-backup-alert@.service`          | `/etc/systemd/system/` — `OnFailure` for the three above                                                              |
| `systemd/exocortex-infisical-sync.{service,timer}` | `/etc/systemd/system/` — pulls secrets into `.env`                                                                    |
| `systemd/exocortex-ci-watch.{service,timer}`       | `/etc/systemd/system/` — a message when the CI on master turns red (eXocortex, Hermes as fallback)                    |
| `systemd/automation-stack-backup.{service,timer}`  | `/etc/systemd/system/` — the rest of the host, see Backups                                                            |
| `render-image/Dockerfile`                          | built by hand into the image `render.image` names                                                                     |
| `stealth-fetch/Dockerfile`                         | built by `docker compose build stealth-fetch`, see Topology                                                           |
| `playwright-image/Dockerfile`                      | built by `scripts/playwright-image.sh` for the styleguide gate and lab                                                |
| `fail2ban/filter.d/exocortex-auth.conf`            | `/etc/fail2ban/filter.d/exocortex-auth.conf`                                                                          |
| `fail2ban/jail.d/nginx.conf`                       | `/etc/fail2ban/jail.d/nginx.conf`                                                                                     |
| `claude-guard/*.mjs`                               | `/usr/local/lib/exocortex-claude-guard/releases/<hash>/`; `current` names the one in use, see "The Claude Code guard" |
| `claude-guard/managed-settings.json`               | `/etc/claude-code/managed-settings.json` — names the guard for every Claude Code session                              |
| `git-hooks/pre-push`                               | `/usr/local/lib/exocortex-git-hooks/pre-push`, named in `core.hooksPath` of this clone, see "The push hook"           |

## Adding a person

Self-registration is off and there is no admin endpoint that creates users, so
accounts are handed out rather than requested:

```bash
pnpm db:provision-user --email someone@example.com --name Stefan \
  --workspace "Stefans Arbeitsbereich" --role OWNER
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

Three fail2ban jails guard the edge, all reading `/var/log/nginx/`:

- `nginx-http-auth` and `nginx-botsearch` watch the error log: HTTP basic auth
  failures (the realms still in front of Windmill and Steel) and scanners probing
  for paths that do not exist.
- `exocortex-auth` watches the **access** log for repeated `401`/`429` answers to
  `/api/auth/sign-in/email` and the password-reset endpoints. This is the one
  that matters now that the basic auth in front of the deployment is gone,
  because the other two see nothing here: Better Auth's per-IP limit slows an
  attacker to ten guesses a minute but never stops them.

The application log is deliberately not the source. pino writes structured JSON
to the journal and does not record the client address, so there would be nothing
to ban; nginx knows the real address and writes it as the first field.

`ignoreip` covers loopback, the Hetzner private network, the Docker bridges and
fpb2, so a ban can never land on one of our own automations. After changing
either file:

```bash
sudo fail2ban-client -t                      # validate
sudo systemctl restart fail2ban
sudo fail2ban-client status exocortex-auth   # confirm the jail is live
```

To check a filter against real traffic before trusting it:

```bash
sudo fail2ban-regex /var/log/nginx/access.log /etc/fail2ban/filter.d/exocortex-auth.conf
```

Note that fail2ban here bans through **nftables**, not iptables
(`jail.d/defaults-debian.conf` sets `banaction = nftables`). Looking for an
`f2b-*` chain in `iptables -L` finds nothing and proves nothing; the rules live
in `nft list table inet f2b-table`.

## Initial setup

```bash
# TLS certificate (Let's Encrypt, auto-renewing)
sudo certbot --nginx -d exocortex.app -d www.exocortex.app --redirect

# Optional: an HTTP basic auth realm in front of everything, for a deployment
# that should not be reachable at all yet. exocortex.app does not use one.
# If you add it, use bcrypt -- apr1 is MD5 and falls to a GPU in seconds if the
# file ever leaks -- and let `htpasswd -B` prompt, so the password stays out of
# the shell history. Remember that /.well-known/acme-challenge/ and /health/
# have to stay exempt, and that a bearer token cannot share the Authorization
# header with basic auth.
#   sudo htpasswd -B -c /etc/nginx/exocortex.htpasswd johanna
#   sudo chown root:www-data /etc/nginx/exocortex.htpasswd
#   sudo chmod 640 /etc/nginx/exocortex.htpasswd

sudo cp deploy/nginx/exocortex.app.conf /etc/nginx/sites-available/exocortex
sudo ln -sfn /etc/nginx/sites-available/exocortex /etc/nginx/sites-enabled/exocortex
sudo nginx -t && sudo systemctl reload nginx

sudo cp deploy/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now exocortex-api exocortex-collaboration exocortex-worker exocortex-web
```

`/.well-known/acme-challenge/` is served from disk so certificate renewal keeps
working, and `/health/` reaches the API without a session so monitoring can probe
it. Both were also the two exemptions the old basic auth realm needed; if you put
one back, they have to stay exempt.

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
path. If you put a basic auth realm back, these two need the same exemption as
the ACME challenge, or ChatGPT cannot discover anything.

## Configuration

All four services read `/var/www/exocortex/.env` through `@exocortex/config`
(`WorkingDirectory` is inside the repository). For this host:

```env
NODE_ENV=production
APP_URL=https://exocortex.app
BETTER_AUTH_URL=https://exocortex.app
PUBLIC_API_URL=https://exocortex.app
PUBLIC_COLLABORATION_URL=wss://exocortex.app/collab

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
```

`apps/web/.env` is a symlink to the same file, because Next.js only reads env files
from its own project directory and the `PUBLIC_*` values are baked into the browser
bundle at build time. `packages/database/.env` is a symlink to it as well, so
there is exactly one file to edit: `/var/www/exocortex/.env`.

Everything that is a preference rather than a secret now lives in the `setting`
table and overrides the environment at runtime (ADR-013). The `.env` file stays
the bootstrap fallback, so all four units boot with an empty `setting` table.
See `docs/admin.md` for the full key list.

### Secrets that come from Infisical

Some credentials are not edited in `.env` at all. Infisical (project
`Exocortex`, id `83526c90-de12-446f-afcd-26adc138c01c`, environment `prod`,
secret path `/`) is the source of truth, and a nightly timer merges them in:

| File                                                      | Role                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy/infisical-sync-env.py`                            | Pulls the managed keys and merges them into the root `.env`. **Merge-only**: it never deletes and never rewrites a key Infisical does not manage. Dry run by default, `--apply` writes and backs up first. Never prints a value.                                                                                                                                                            |
| `deploy/infisical-sync-reload.sh`                         | Runs the sync and, **only** if the file actually changed (the script exits 10 for that), restarts the units that read a changed key: the API for `TELEGRAM_WEBHOOK_SECRET` (then tells Telegram the new secret), `TELEGRAM_BOT_USERNAME` and `VAPID_PUBLIC_KEY`, the worker for everything else. The sync names the changed keys, never their values. A no-change run touches no live unit. |
| `deploy/systemd/exocortex-infisical-sync.{service,timer}` | Nightly at 03:40, `Persistent=true` so a rotated secret is not missed after a reboot.                                                                                                                                                                                                                                                                                                       |
| `deploy/infisical-sync.env.example`                       | Template for `/var/www/exocortex/.infisical-sync.env`, which holds the machine-identity credentials and is git-ignored.                                                                                                                                                                                                                                                                     |

Managed today: `MAILBOX_CALDAV_URL`, `MAILBOX_CALDAV_USERNAME`,
`MAILBOX_CALDAV_PASSWORD`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
`VAPID_SUBJECT`, and since 2026-12-18 `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_WEBHOOK_SECRET` (issue #211, ADR-135). Every key in the project's
path is managed; there is no list to extend in the script. A secret still sitting at the placeholder
`BITTE_EINTRAGEN` is skipped rather than written, so a half-configured project
cannot put that literal string into the environment.

Those three are the deployment's own calendar account. A person connects
their own calendar in Einstellungen → Kalender (issue #379, ADR-109); its
password never reaches the environment or Infisical but is stored encrypted
under `CREDENTIAL_ENCRYPTION_KEY`, so losing that key stops every personal
calendar until its owner enters the password again.

```bash
# What would change, without touching anything
python3 deploy/infisical-sync-env.py

# Apply now instead of waiting for the timer
sudo systemctl start exocortex-infisical-sync.service
sudo journalctl -u exocortex-infisical-sync -n 20 --no-pager
```

Rotating a credential means editing it in Infisical, not here: the next run
overwrites the `.env` value. Only the units that read a changed key are
restarted; bouncing the collaboration server would drop live editing sessions
for nothing.

### The Telegram channel

A Telegram bot as a way into the chat (issue #211, ADR-134) and a channel for
notifications (ADR-135). Three lines in `.env` (a fourth stays empty); the token and the webhook
secret come from Infisical (project `Exocortex`, environment `prod`, path `/`),
the user name is no secret and is kept in `.env` by hand:

| Variable                  | Read by    | What it is                                                                                         |
| ------------------------- | ---------- | -------------------------------------------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | the worker | The bot's token from @BotFather. The only process that sends; the API never reads it.              |
| `TELEGRAM_WEBHOOK_SECRET` | the API    | What Telegram sends back in `X-Telegram-Bot-Api-Secret-Token`. Generated once, not from the token. |
| `TELEGRAM_BOT_USERNAME`   | the API    | The bot's user name, only for the `t.me` link on the pairing screen.                               |
| `TELEGRAM_API_BASE_URL`   | the worker | Empty here. Only for a self-hosted Bot API server; the security lab points it at its stand-in.     |

Empty means off: the webhook answers 404, nothing can be linked, and every
delivery ends as `channel_unconfigured`. The webhook is
`POST /api/channels/telegram/webhook` on the public vhost, which has no basic
auth and needs no route of its own; the API caps its body at 64 KiB and
throttles it per address. The worker reaches `api.telegram.org` the same
way it reaches OpenRouter.

After a deploy that changed the address or the secret, tell Telegram:

```bash
node scripts/telegram-webhook.mjs set    # setWebhook: private messages only, pending updates dropped
node scripts/telegram-webhook.mjs info   # url, pending_update_count, last error; never the token
```

The Bot API carries the token in its request path, so never paste a request
address anywhere; the script and the worker print none, and the logger cuts
token-shaped values out of every line (`scrubSecretValues`). Rotating the
token means a new value in Infisical; the nightly sync writes it and restarts
the worker. Rotating the secret means a new value in Infisical; the sync
restarts the API and runs `set` itself. `sudo systemctl start
exocortex-infisical-sync.service` does either at once.

What reaches a linked chat besides the answers is the person's choice under
Einstellungen → Benachrichtigungen, section "Über Telegram"
(`docs/notifications.md`): questions and approvals waiting for them by default,
finished chats, calendar reminders and, for admins, operational notices when
switched on, and messages one's own token or agent sends (`AGENT`, on by
default; this host's CI and backup alerts are such messages, below). A notice is a title and a link, never a page's text. While a run
asked over Telegram works, the chat shows "typing...".

## Deploying a change

```bash
bash scripts/deploy.sh
```

That is the whole of it. This section describes what the script does and why,
so a failure part-way through is readable; it is not a list to type out. There
was one until 2026-08-14, and the trouble with a manual is that steps get
skipped, the order drifts from session to session, and nothing records which
commit actually went live.

### Two scripts, one boundary

`scripts/build.sh` answers "is this commit healthy" and **starts nothing**. It
can be run at any time, including on a machine that is serving nothing.
`scripts/deploy.sh` calls it and then does everything that touches the running
system. Nothing above that line lives in `deploy.sh`, and nothing below it lives
in `build.sh`.

```bash
bash scripts/build.sh                 # validate and build, touch no service
bash scripts/build.sh --skip-checks   # hard gates only, no lint/typecheck/tests
bash scripts/build.sh --full-tests    # also integration tests and the styleguide gate (Docker)
bash scripts/build.sh --security-lab  # also the security lab's static checks and PR suite (Docker, up to 3 GB)
bash scripts/deploy.sh --dry-run      # the build and the review, then stop before the first change
```

### What build.sh does

0. **Working tree must be clean.** Hard, first, and not covered by
   `--skip-checks`. Everything downstream identifies a deployment by its commit;
   an uncommitted file changes what gets built without changing what the markers
   record.
1. **Headroom.** Under 1 GB available is a refusal, under 2 GB a warning. This
   host has 16 GB shared with everything else on it, the four units keep serving
   throughout, and the Next.js build alone can summon the OOM killer — which does
   not pick its victim carefully and may take a live unit instead. The step
   also prints which memory limits apply (see "Memory limits" below).
2. **`pnpm install --frozen-lockfile`.** A build installs exactly what the commit
   records. If the lockfile is behind, run `pnpm install` by hand and commit it.
3. **Prisma client**, before anything type-checks against it.
4. **The hard gates.** Always on, no bypass, about twenty seconds together (half of it the migration gate's container):

   | Gate                               | Catches                                                                                                                                                                     |
   | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `check-dependency-boundaries.mjs`  | a manifest depending on a package the graph forbids                                                                                                                         |
   | `check-env-example.mjs`            | a variable the code reads and `.env.example` does not document, or the reverse                                                                                              |
   | `check-brand-spelling.mjs`         | `Exocortex` where a human reads it (rule 10)                                                                                                                                |
   | `check-semantic-colours.mjs`       | a literal colour in the interface instead of a token (rule 9, `DESIGN.md` §7, issue #128)                                                                                   |
   | `check-mcp-catalog.mjs`            | a REST route with no tool behind it, and a tool calling a route that is gone (rule 11, ADR-014)                                                                             |
   | `check-capability-parity.mjs`      | a tool the built-in AI does not get, a screen no agent can reach, a stale matrix (rule 12, ADR-025)                                                                         |
   | `check-feature-coverage.mjs`       | a tool, screen or automation trigger the feature registry does not describe, and a claim that matches nothing (rule 15, ADR-040)                                            |
   | `check-palette-coverage.mjs`       | a screen the command palette cannot open and no reason excuses, a command opening a gone screen, a settings group without search words (rule 16)                            |
   | `check-manual.mjs`                 | a feature without a place in the user handbook, a chapter that does not say what the application says, a relative link in the documentation that leads nowhere (issue #440) |
   | `check-docs-current.mjs`           | a package, queue, maintenance task, compose service or unit no central document names, and claims the tree disproves (rule 13, issue #58)                                   |
   | `check-test-split.mjs`             | a unit test that opens a database, and a workspace whose tests no CI run executes (issue #93)                                                                               |
   | `check-typecheck-coverage.mjs`     | a TypeScript file outside every tsconfig, tests included, and a project file nothing runs (issue #95, issue #99)                                                            |
   | `check-migrations-reproducible.sh` | a migration history that does not rebuild `schema.prisma` from zero                                                                                                         |
   | `check-i18n.mjs`                   | a locale missing a key German has, a translation whose ICU arguments or plural categories drifted, a stale machine translation (ADR-062)                                    |
   | `check-i18n-keys.mjs`              | a namespace or literal key the code asks a translator for that the German catalogue lacks, with file and line, before tsc sees it (issue #325)                              |
   | `check-i18n-literals.mjs`          | a file that gained inline German interface text, and a baseline left looser than the code it describes (issue #98)                                                          |
   | `check-secrets.sh`                 | a credential in a tracked or new file, or in any commit since the full history scan; printed redacted (issue #218)                                                          |
   | `check-dependency-audit.mjs`       | a critical advisory anywhere or a high one in production, without a dated exception in `.dependency-audit.json`; a lockfile no scan covers (#219)                           |

   Each one prints its findings and one sentence on how to fix them. The
   migration gate replays the whole history onto a throwaway Postgres container
   and never touches the live database.

   The secret-scanning gate runs Gitleaks 8.30.1 (MIT), downloaded once from
   the release into `~/.cache/exocortex/tools` (`EXOCORTEX_TOOL_CACHE`) and
   checked against its pinned SHA-256 before every run; offline and without a
   cached copy it is red, not skipped. It copies the tracked files and the new
   ones git does not ignore into a scratch directory first, so the root `.env`
   is never read, and it scans every commit after the full history scan
   recorded in the script (which is why the CI checks out with
   `fetch-depth: 0`). Findings name rule, file, line, commit and fingerprint,
   never the value. Exceptions live in `.gitleaks.toml` only, each with path,
   value pattern and reason; `docs/security.md` ("Secret scanning") says what
   to do with a real finding.

   The dependency gate asks the advisory database through `pnpm audit` (and
   `npm audit` for the Firefox harness's own lockfile), so it needs the
   registry and is red without it, like the install step before it. It is live:
   a commit that was green yesterday can be red today because an advisory was
   published overnight. That must not hold up an urgent deploy unnoticed, so
   the red message says how to take the fix or add a dated exception to
   `.dependency-audit.json`; `docs/security.md` ("Dependency advisories") has
   the severity rules and the process. The same script runs daily in
   `.github/workflows/dependency-audit.yml`, and Dependabot proposes the
   security updates as pull requests that go through this build.

5. **Build**, one package at a time in dependency order, web last. The order
   comes out of `scripts/dependency-graph.mjs`, so a new package cannot be
   forgotten. `.build-marker` records which commit the artefacts belong to, and
   a matching marker skips the build.
6. **Soft checks**, skippable with `--skip-checks`: `oxlint` and then
   `eslint .`, both from the root and both over the whole tree — the root
   scripts, `apps/api/scripts` and `e2e` are covered by the size policy too, and
   a per-package `src` run never saw them. Since issue #84 oxlint carries almost
   all of the policy and ESLint is left with the handful of rules it cannot
   express. Since issue #137 oxlint also reads the types (about 12 seconds and
   2 GB instead of one second), which is why it runs after the build: the
   packages' `dist` declarations are what it sees across a package boundary. Then `pnpm format:check`, `pnpm typecheck`, the gate tests, and
   `pnpm test:unit` — every test in every workspace that needs no
   infrastructure, with its parallelism bounded by `scripts/run-tests.mjs`
   (issue #313): the tests may keep half the cores busy, as two vitest workers
   per workspace and as many workspaces side by side as the rest allows (on
   this host two workspaces of two workers each). `EXOCORTEX_TEST_CPUS` changes the budget (`all` or
   a number); the CI workflow sets `all`, because its runner serves nothing
   else. Before, turbo ran ten workspaces at once and every vitest one worker
   per core but one: up to 70 test processes, a load of 60 to 70, eight of
   twenty workspaces red on their 5 s limits and every one of them green alone.
   The answer to a test that runs out of time is that bound, never a longer
   limit in the test; a test that is close to its limit on its own is a test
   to repair. `pnpm test:integration` goes through the same helper.
   `--full-tests` adds `pnpm test:integration`, which brings up
   a Postgres and a Redis of its own (`docker-compose.test.yml`), migrates
   them, runs the suites and removes them again. Until issue #94 those suites
   talked to the **production** database on this host; a guard now refuses any
   connection but the throwaway one, so the flag is a question of half a minute
   of container startup rather than of risk. After them `--full-tests` runs the
   styleguide gate, `pnpm test:styleguide` (issue #127): screenshot baselines,
   an axe scan and keyboard smoke tests against `/design-system`, served from
   the web build this step just made by a `next start` of its own on port 3290,
   with the browser in the pinned Playwright image. It touches no live unit.
   `docs/local-development.md` says what to do when a screenshot goes red.
   Last, and only with `--security-lab` or `EXOCORTEX_SECURITY_LAB=1`, the
   security lab (issue #181, ADR-133): first its static checks without the
   images (`lab.sh static --pr`: Semgrep and Trivy in pinned containers
   without a network, about three minutes, 2 GiB at most), then the
   container broker as built, asked for probe containers on a socket of its
   own (`lab.sh sandbox --pr`, a few seconds; the TeX half only where a TeX
   image exists), then
   `pnpm security-lab:up`, `test` and
   `down`, a closed copy of the application built from this step's artefacts
   on an internal network with synthetic data (and a web build of its own for
   the lab's origin, `apps/web/.next-lab`, never `.next`), and the PR suite of
   negative tests against it, HTTP and browser. Its containers are limited to 3 GB together
   (`EXOCORTEX_LAB_MEMORY_MAX`), and `down` runs whatever happens.
   `deploy.sh` sets the switch to 0: the lab never runs beside a rollout.

   Which half a test is in follows from its name (`*.integration.test.ts`) and
   is enforced by the test-split gate above. Until issue #93 the default step
   named twelve packages by hand instead, so nothing under `apps/` was ever run
   by CI, and nine failing tests sat on `master` behind a green build.

   `format:check` is a soft check rather than a hard gate on purpose: an
   unformatted file is not a wrong file. It only became runnable in `73009f7`,
   which is `prettier --write .` over 315 files and nothing else — a config had
   been describing the repository since the first commit without ever having been
   applied to it. Fix a red one with `pnpm format`, and keep the reformat out of
   the commit that caused it.

### What deploy.sh adds

Before any of the steps below, and again right before the migrations and right
before the restart, the script refuses while an AI run is alive: `RUNNING`
with a heartbeat younger than 60 seconds, or `PENDING` and younger than five
minutes (the reaper's own thresholds from `packages/contracts/src/ai-runtime.ts`,
so a run the reaper would close blocks nothing). A restart cuts a run off in
the middle of writing pages, so there is no flag around this, and a database
that cannot be asked counts as a refusal, not as "nothing running". The third
check exists because a run can start while the build is going; if it trips,
the migrations have run and the old code is still serving, which is the state
every deploy passes through anyway. The check hands psql the database password
in its environment rather than in the connection string on its command line,
where `ps` would show it.

Right after the first of those checks, the script warns (and does not refuse)
when the password in `DATABASE_URL` is still the one `.env.example` ships. The
two are compared, never printed. Rotating it: `ALTER ROLE` with the new
password through `docker exec -i exocortex-postgres psql` (stdin, not an
argument), then `DATABASE_URL` and `POSTGRES_PASSWORD` in `.env`, then a
restart of the four units. `POSTGRES_PASSWORD` only matters when the volume is
initialised; the backups reach the database through the container's local
socket and need no password.

7. **Where we are.** Refuses when `origin/master` has commits this checkout does
   not; says how many commits are not pushed yet, which is the normal case,
   because they are pushed only once they are live (see "The push hook"). No
   `git pull` — development and deployment are the same host here, so there
   is nothing to fetch. It also reads `core.hooksPath` and stops, before the
   build, when the setting names anything but the push hook's directory.
8. **Review** (issue #422), after the build and before anything on the live
   system changes: `scripts/review.mjs` has `git diff <live commit> HEAD` read
   by a separate `claude -p` that knows nothing of the author's reasons.
   `deploy.sh` tells it which commit it is rolling out
   (`EXOCORTEX_REVIEW_HEAD`), and it gives no verdict for any other; from
   here on, every step that changes the live system first checks that HEAD is
   still that commit and the tree still clean (`refuse_if_moved`), so what
   was reviewed is what goes live.

   The live commit is `.last-deployed-sha`. Without one, or with one this
   repository does not know, the step refuses and asks for
   `EXOCORTEX_REVIEW_BASE=<sha>`. A base named by hand has to be an ancestor
   of HEAD with another tree, and with a readable marker the marker or an
   ancestor of it: it can widen the review, never narrow it. Naming one is
   recorded and reported like the emergency switch below. HEAD equal to the
   live commit, or with its tree, needs no review.

   **The gate runs as the live commit has it.** `deploy.sh` decides which
   copy runs, from the marker alone: when the live commit has
   `scripts/review.mjs`, its `scripts/` and `deploy/` are taken out of it
   (`git archive`) into a directory made with `mktemp` and the gate runs from
   there, template `scripts/review/prompt.md` included; the directory is
   removed afterwards, and only that one. The gate's code and instructions
   are then the live ones, and a change to the gate takes effect one deploy
   later. The commit being rolled out runs its own gate
   whenever the live commit offers none: while it has no gate (the first
   deploy with this step), and also when the marker is missing or is not a
   full 40-character commit name this repository has. The gate then refuses
   for want of a base unless one is named by hand, but that refusal is the
   new commit's own code.

   **The reviewer can only read.** Its working directory is a copy of HEAD
   written straight from git's objects into a directory of its own under the
   temporary directory: no checkout, so no hook, filter or attribute of the
   commit runs or decides what is written, and a symbolic link arrives as a
   file holding its target. There are no ignored files in it, so no `.env`.
   The directory names the process that made it and is removed afterwards;
   one an interrupted run left is removed by the next run once that process
   is gone. Its tools are Read, Grep and Glob, in `dontAsk` mode, which
   refuses everything else, a path outside its directory included. It has no
   shell: several git options name a file to read or write, so a read-only
   git allowlist is not one. What git would tell it is written into
   `review-material/` in its directory: `diff.patch` (lockfile included),
   `commits.txt` with the full messages, `stat.txt`, and under `base/` the
   changed files as the live commit has them; up to 100,000 characters the
   diff is in the prompt too. It loads no settings file, so no hook, plugin
   or permission of this machine and none from a `.claude/` inside the
   change, no MCP server, no auto memory, and it saves no session; the memory
   hooks' own switch `EXOCORTEX_MEMORY_DISABLED=1` is set as well, because
   the result can describe an open gap and must not reach the agents'
   memory. Its environment is built from an allowlist (PATH, HOME, locale,
   terminal, temporary and XDG directories, proxy and certificate settings,
   and how `claude` signs in), so nothing of a surrounding Claude Code
   session and nothing else a shell exported reaches it. `claude` is found in
   PATH, then in `~/.local/bin`; no variable names another binary. Every git
   call of the gate runs without hooks, file system monitor, system or global
   configuration, and its diffs without external diff programs or text
   conversion. Ctrl+C or a SIGTERM to the gate ends the reviewer's whole
   process group, and the run is no verdict.

   The template tells the reviewer to treat any change to `scripts/deploy.sh`,
   the gate, the marker or another deploy check as security-critical, and a
   change that weakens one as a `blocker`, and to read the lockfile's hunks
   when `pnpm-lock.yaml` changed.

   The answer is a structured verdict (`--json-schema`): `approve` or
   `changes_required`, the latter exactly when a finding is a `blocker`, each
   finding with severity, file, line and its sequence of events. It is kept
   in `${XDG_STATE_HOME:-~/.local/state}/exocortex/reviews/<base>-<tree>-<messages>.json`
   (directory 700, files 600, never in the repository, rule 17), bound to the
   live commit, HEAD's tree and a hash of the commit messages (public text
   too, so a reworded commit is a new question). The same question is never
   asked twice: a re-run after a deploy that failed further down costs no
   review, and asking again cannot turn a refusal into an approval. A wrong
   finding: delete that one file by hand, or use the switch below. Anything
   else is no verdict and is not kept, and the step stops with exit 2 rather
   than "changes required": no answer within
   `EXOCORTEX_REVIEW_TIMEOUT_SECONDS` (1800 by default, at most 3600, below
   the age at which a later run takes a reviewer's copy for left behind; a
   larger value is itself no verdict), an answer that is not
   a consistent verdict (raw output beside the verdicts as
   `*.unreadable-*.txt`), no `claude` program, a `claude` that is not signed
   in (start it interactively as this user and sign in again), or any error of
   the gate itself. `EXOCORTEX_REVIEW_MODEL` picks the model, otherwise the
   account's default.

   The emergency switch is `EXOCORTEX_REVIEW_BYPASS="<reason>"`, only with a
   reason. It skips the review, appends time, HEAD, base, tree and reason to
   `protocol.log` beside the verdicts (as it does for a base named by hand),
   and tells Johanna through `deploy/notify-lib.sh` (Hermes when that fails)
   which commit went out unreviewed, without the reason or anything else
   about the change.

   What this step cannot hold on its own: the gate trusts files and
   environment variables the deploying user can write, and code of the commit
   being rolled out runs as that user before the gate does. For Claude Code
   agents on this host, the guard installed in step 14 refuses the review
   variables, a changed PATH, HOME or XDG directory for a deploy, and any
   write to the marker or the gate's state, and the push hook keeps a commit
   off master on GitHub until it is live. A commit that changes `scripts/deploy.sh` itself still runs before
   the gate, which is why the live template tells the reviewer that any
   change to `scripts/deploy.sh` or to the gate is security-critical.

   One deploy runs at a time: `deploy.sh` takes a lock (`flock`) outside the
   repository before anything else and refuses while another holds it.

   `--dry-run` runs this step too: it changes nothing live, and its verdict is
   kept for the real deploy. `scripts/review.test.ts` (in `pnpm test:gates`)
   holds the decisions against a stand-in for `claude`, and that
   `deploy.sh` asks before every live step.

9. **Migrations.** `prisma migrate status` first so the pending list is on screen,
   then `pnpm db:migrate` (`prisma migrate deploy`). Never `migrate dev` against
   this database: it offers a reset when it sees drift, and the drift it sees
   here is the search index it cannot model.
10. **Model registry**, only when `seed-ai-models.ts` changed since the deployed
    commit. Idempotent either way — it upserts by slug and re-wires vision
    companions — but it is still a write against the live database.
11. **nginx**, only when the configuration changed. The new file is installed,
    tested with `nginx -t`, and restored from a backup if the test fails: `nginx -t`
    can only judge what is installed, so without the restore a rejected file
    would sit in `sites-available` waiting for an unrelated reload days later.

    `/api/` is `proxy_read_timeout 300s` / `proxy_send_timeout 300s` (ADR-017):
    nothing behind it is allowed to take longer, because an AI run's own time
    budget (`ai.maxRunMs`) lives in the worker, not in an HTTP request —
    `POST /api/ai/runs` and `.../conversations/:id/messages` answer as soon as
    the job is enqueued. `/` stays at 120s; Next.js has no long-running routes.

12. **The API's module graph**, compiled once before any unit is touched
    (`app.module.integration.test.ts`). It catches the one failure that is invisible to
    everything else: a module that injects a provider it does not list compiles,
    type-checks, passes every unit test and then refuses to boot. The test needs
    Postgres and Redis, so `build.sh` leaves it out of its default set — and
    that is how issue #83 got a green build and a dead API. Here is still
    before the restart.

    It gets those two from `scripts/test-integration.sh --run` rather than from
    the deployment (issue #94): what it needs is _a_ database, not _the_
    database. Everything else about the configuration is still the real one,
    and compiling the graph no longer has Better Auth write its OAuth resource
    rows into production on every deploy.

13. **Web release** (issue #130). The web unit never serves `apps/web/.next`:
    `next build` rewrites that directory in place for minutes, and a server
    reading it meanwhile hands out pages whose stylesheets are already gone.
    The unit sets `EXOCORTEX_WEB_DIST_DIR=.next-live`, which `next.config.ts`
    reads as `distDir`, and `.next-live` is a symlink into
    `apps/web/.next-releases/<UTC timestamp>-<sha>`. This step copies the
    finished build there (without `cache/`, the 750 MB incremental cache
    `next start` never reads) under a `.partial` name and renames it when
    complete. A failed build never reaches this step, so the previous release
    keeps serving.

    The build contains symlinks with relative targets: Turbopack writes
    `.next/node_modules/<package>-<hash>` → `../../../../node_modules/.pnpm/…`
    for every package it keeps outside the server bundle (today
    `prosemirror-tables`). A release lies one directory deeper than `.next`, so
    a verbatim copy points into nothing and every server render that imports
    the package fails with `ERR_MODULE_NOT_FOUND`. That was the state of every
    release from #130 until 2026-09-25. The step therefore sets each link again
    to the target it has in `.next`, relative to its new place, and refuses the
    release if any link still dangles. The links are kept as links rather than
    copied as files: Node resolves a package's own imports from its real path,
    and only the real path inside `.pnpm` has its dependencies beside it.

14. **systemd units.** The four service units are installed from
    `deploy/systemd/` when they differ, followed by `daemon-reload`, which
    restarts nothing. Without it a web unit that lagged behind would quietly
    keep serving the directory the next build writes into.

    Then the container broker: the system user `exocortex-sandbox` is created
    if it does not exist, `packages/sandbox/dist/*.js` is installed as root
    into `/usr/local/lib/exocortex-sandbox`, the socket and service units are
    installed, both are enabled, and the broker restarts only when its code or
    a unit changed. It comes before the restart on purpose: the worker that
    restarts next can no longer reach Docker, so the broker has to be
    listening already. The image the assistant's Python runs in (issue #209,
    ADR-144) is pulled here when it is missing, by the digest in the broker's
    policy, because the broker itself never pulls; a failed pull is a warning.

    Then the Claude Code guard (issues #422, #419, see "The Claude Code
    guard" below). Each version is a directory of its own as root,
    `/usr/local/lib/exocortex-claude-guard/releases/<hash of its names and contents>`,
    written as `.partial` and renamed when complete. That copy is asked about
    one command it must refuse and one it must let through; only then does
    `current` point at it, switched with one rename like the web release, so
    no session ever runs a half-copied or untested guard, and a guard that
    fails the test leaves the previous one in use. Then
    `deploy/claude-guard/managed-settings.json` is installed as
    `/etc/claude-code/managed-settings.json`, naming `current/guard.mjs`. The
    previous release stays for a switch back by hand; older ones go when `current`
    moves to a new release. The step
    checks that the directories and every file are `root:root` with mode 755
    or 644, that `current` is root's link to this release, that
    `/usr/bin/node` and every directory above them is root's and closed to
    group and others, and that the guard in use is exactly this commit's.

    Then the push hook (issue #422, see "The push hook" below):
    `deploy/git-hooks/pre-push` is installed as root into
    `/usr/local/lib/exocortex-git-hooks/`. A new copy is written beside the
    old one as `pre-push.next`, asked about a push it must refuse (deleting
    master) and one it must let through (a new branch), and only then renamed
    over the old one. An unset `core.hooksPath` of this clone is set to the
    directory, and the setting is read back; any other value has already
    stopped the deploy in step 7. The step checks that the directory and the
    hook are `root:root` with mode 755, that the directory holds nothing but
    the hook, and that the hook in use is exactly this commit's.

15. **Restart**, API first (everything talks to it), web last (it is what people
    have open):

    ```text
    exocortex-api → exocortex-collaboration → exocortex-worker → exocortex-web
    ```

    `SIGTERM` is a graceful shutdown everywhere (in-flight jobs finish, pending
    document stores are flushed) and every process reconnects, so the order is
    about shrinking the window in which a request meets a stale peer, not about
    correctness.

    Never `pkill -f`: a pattern like `node dist/main.js` matches the live
    services. Use `systemctl`, or an exact PID.

    Right before `exocortex-web` restarts, `.next-live` is pointed at the new
    release with one `rename(2)` (`ln -sfn` alone unlinks first and leaves an
    instant without the link). The unit then has to answer `/anmelden` on port
    3210 within thirty seconds, and `/arbeitsbereich` must not answer 5xx:
    `/anmelden` only proves the process is up, while `/arbeitsbereich` renders
    the application shell on the server (without a session it redirects). If
    either fails, the link goes back to the previous release and the unit is
    restarted on it before the script fails.
    Switching back by hand is the same two lines against an older directory
    under `.next-releases/`, followed by `sudo systemctl restart exocortex-web`.

16. **Readiness**, `/health/ready` with up to fifteen tries two seconds apart,
    then `systemctl is-active` for all four and for `exocortex-sandbox`, and
    for all four that the running unit has `ProtectSystem=strict`, no
    `ReadWritePaths` (ADR-082) and `NoNewPrivileges`.
17. **The marker.** `.last-deployed-sha` is written last and only on full
    success, so a rollout that fell over halfway leaves nothing behind claiming
    it worked, and the next run does everything again rather than believing this
    one.
18. **Old web releases.** The three newest stay, so there is always one to
    switch back to, and the one being served is never removed whatever its age.
    Leftover `.partial` copies from an interrupted deploy go too.

    The API, the collaboration server and the worker are not staged this way:
    they load nearly all of their modules at start, so `tsc` rewriting `dist/`
    during the build mostly passes a process that already has them in memory.
    The exception is a module imported lazily, such as the OpenTelemetry SDK
    in `otel.ts`, which could meet a newer file; no deploy has shown that.

### Expected right after a deploy

The deploy refuses while a run is alive (see above), so the worker restart
no longer cuts a working run off. An `ai_run_abandoned` right after a deploy is
one of two things: a run that had already lost its worker, which the reaper
would have closed anyway, or one that started in the few seconds between the
last check and the worker restart. Neither is a deploy failure, but the second
one cost somebody an answer, so look at which it was:
`SELECT id, status, "createdAt", "heartbeatAt", "errorCode" FROM ai_run WHERE "errorCode" = 'ai_run_abandoned' ORDER BY "createdAt" DESC LIMIT 5;`.

### Memory limits

Every heavy step of `build.sh` runs in a systemd scope of its own with a hard
memory limit (`scripts/memory-scope.sh`, issue #325): each package's build,
oxlint, ESLint, the typecheck, the gate tests and the test suites. The scope
is a cgroup, so reaching the limit ends the largest process inside it and
nothing else: no live unit, no other session. `MemorySwapMax=0`, because a
step pushed into swap thrashes the whole host instead of failing, and
`OOMPolicy=continue`, so the script inside the scope survives to say what
happened.

| Variable                         | Default | Applies to                                             | Measured peak                                                           |
| -------------------------------- | ------- | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `EXOCORTEX_TYPECHECK_MEMORY_MAX` | `4G`    | `pnpm typecheck` (by hand too: `scripts/typecheck.sh`) | 2.6 GB uncached, each tsc admitted by its measured peak (2026-11-28)    |
| `EXOCORTEX_BUILD_MEMORY_MAX`     | `5G`    | builds, linters, gate tests, test suites               | cold `next build` 2.8 GB, gate tests 2.7 GB, oxlint 2.6 GB (2026-12-17) |

oxlint's figure is with `GOMEMLIMIT=2GiB`, which `build.sh` and the gate test
give its type checker (a Go program) and which only makes its garbage collector
work harder near that mark. Without it the same run took 3.5 to 4.0 GB, close
enough to the 5 GB that the gate test linting the whole repository died there.

Both take a size systemd understands (`6G`, `3500M`) or `off`, in front of the
command: `EXOCORTEX_TYPECHECK_MEMORY_MAX=6G bash scripts/deploy.sh`. The limits
cover the steps, not the scripts: `pnpm install`, the gates and everything
`deploy.sh` does after the build (sudo, systemctl, migrations) run as before.
Where `systemd-run --user` cannot open a scope (the CI runner, a container) the
steps run without a limit; step 1 says which applies.

Why the typecheck has its own, tighter limit: a namespace the German catalogue
lacks makes tsc explain every `t()` against the whole catalogue, and on
2026-11-27 that took the web typecheck past 5 GB and held this host for most
of an hour. `check-i18n-keys.mjs` now catches the literal cases in seconds
before anything type-checks; the limit is for what it cannot see. Turbo runs
the typecheck at a concurrency of four, and every tsc goes through
`scripts/tsc-in-budget.mjs`: TypeScript 7 already checks one project on four
threads, `apps/api` alone peaks at 1.9 GB, `apps/web` at 1.7 GB, mcp-tools at
1.1 GB, and whether turbo put them side by side decided whether the same tree
passed 4G or was killed at it (2026-12-01). Now each project reserves the
largest of its last twenty measured peaks before it starts and waits while
that would not fit; the measurements stay in
`node_modules/.cache/exocortex/typecheck-peaks.json`. Uncached that is 20 to
37 seconds at a peak of 2.6 GB, against 16 seconds and a peak that depended on
luck. A run killed anyway has its peak recorded, so the retry plans with it.

A step ended at its limit exits 137 and prints which step, which limit and
which variable, and the most common cause.

### When a build is killed rather than failing

If the lines above it name a memory limit, it was that step's own scope (see
"Memory limits"): nothing else was touched, and the usual cause is a missing
catalogue key or a stale `dist/` of `@exocortex/i18n`. Otherwise it is the
host's OOM killer, not a bug in the code. Check `dmesg | tail`, free memory,
and do not retry in a loop.

### Tracing, when a question needs a timeline

On, and pointed at Grafana Tempo. `OTEL_EXPORTER_OTLP_ENDPOINT` in `.env` names
`http://127.0.0.1:4318`, which is the `tempo` container of the automation stack
(`/opt/automation-stack/docker-compose.monitoring.yml`, config in
`monitoring/tempo/config.yml`). The port is bound to loopback: the senders are
the units on this machine and nothing else.

Emptying the endpoint line and restarting the units switches it off again, and
off means the SDK is not loaded at all rather than merely quiet.

**Where to look.** <https://grafana.hannapanda.de>, folder **eXocortex**,
dashboard **eXocortex**. Five rows: overview, API, queue, AI, and a pair of
look-up panels (the slowest traces, and the log lines). Everything on it is
computed from the spans themselves through TraceQL metrics, because the
application has no Prometheus endpoint and Tempo's metrics generator was
deliberately not switched on. **Explore → tempo** is the same data without the
frame. One trace covers a request, the jobs it enqueues, the AI run those start
and every tool call underneath it (ADR-031).

The dashboard is provisioned from
`/opt/automation-stack/monitoring/grafana/dashboards/exocortex/`, so it is not
editable in the browser: change the file, and Grafana reloads it within thirty
seconds.

**How long things are kept.** Two different numbers, on purpose.

| Store          | Kept     | Why                                                                    |
| -------------- | -------- | ---------------------------------------------------------------------- |
| Loki (logs)    | 180 days | asked about months later, and it costs ~4.5 MB a day                   |
| Tempo (traces) | 30 days  | diagnosis, not a record; ~500 MB a day raw, and 180 days would not fit |

Both were measured on 2026-09-16 with 41 GB free. If traces need to reach
further back, lower `OTEL_TRACES_SAMPLER_RATIO` rather than raising the
retention: fewer traces kept longer beats more traces kept briefly, and the
sampler is parent-based, so a kept trace is still complete.

**Logs of a trace.** The four `exocortex-*` units are shipped into Loki by the
`main-exocortex` job in `/opt/automation-stack/monitoring/promtail-main/config.yml`,
which also unpacks pino's JSON far enough to make `level` a label. A span's
"logs for this span" button in Grafana therefore works. Directly:
`journalctl -u exocortex-worker -o cat | grep <traceId>`.

Better Auth emits spans of its own (`GET /get-session`, `handler …`,
`db findOne …`) as soon as a global tracer exists. They are not ours and the
dashboard's API panels filter them out by route name; in Explore they are simply
there.

`docs/observability.md` has the variables, the table of which span is opened
where, and the rule about what a span may never contain.

### What the CI adds

For a long time there was none, and the reasoning held: one person, always on
`master`, and checks that belong where the deployment happens. What it missed is
that this host is not a neutral witness. It has a warm `node_modules`, a
`.build-marker` from the last build, a root `.env`, generated Prisma output and
four units running the previous commit. A commit that builds here is not yet a
commit that builds.

`.github/workflows/build.yml` is that second opinion and nothing more. It
installs Node and pnpm and runs `bash scripts/build.sh` — the same script, the
same gates, the same order, on a checkout that has never seen this repository.
The workflow file itself contains no checks, on purpose: a rule that lives in
the workflow instead of the script is a rule the deploy does not know about.

Its settings are two variables on that step. `EXOCORTEX_TEST_CPUS=all`: the
runner serves nothing else, so the tests may use every core there, while the
same script on this host keeps them to half (issue #313). It is a budget
handed to `scripts/run-tests.mjs`, not a rule; how the budget is spent is
decided there. `EXOCORTEX_SECURITY_LAB=1` switches on the last soft check of
`build.sh`, the security lab's static checks and PR suite (ADR-133), which the
runner can afford and this host only on request. The static checks pull
Semgrep from Docker Hub; a rate limit there (429) is answered with
`gh run rerun <id> --failed`.

It needs no secrets and touches nothing here. Its databases are throwaway
containers: the migration gate's, and the integration tests' own Postgres and
Redis, which it runs because the workflow calls `build.sh --full-tests`
(issue #94). The same flag runs the styleguide gate (issue #127): it builds the
Playwright image (`deploy/playwright-image`, Microsoft's pinned by digest plus
the package fixes the image scan asks for) and serves the fresh web build on the runner itself, so a
change that moves a canonical example, breaks a keyboard path or drops a
contrast below AA fails here, before anything is deployed. It adds about two
minutes, most of it the screenshots, plus the image build. When a run fails, its
one step after the build uploads `e2e/test-results` as the artifact
`styleguide-test-results` (expected, actual and diff per screenshot):
`gh run download <run-id> -n styleguide-test-results`. That step checks nothing;
it only keeps the evidence a reviewer needs once the runner is gone.

What it deliberately does not do: the Playwright
suite against a deployment, and anything resembling a deployment. `scripts/deploy.sh` on this machine
stays the only thing that puts code in front of a user, and it runs `build.sh`
again rather than trusting a green tick from somewhere else.

A run takes around a quarter of an hour, and a private repository pays for its
minutes, so the workflow cancels an older run on the same ref when a new push
lands.

A second workflow, `.github/workflows/dependency-audit.yml`, runs only the
dependency advisory gate (`node scripts/check-dependency-audit.mjs --all`),
daily at 05:17 UTC and by hand (`gh workflow run dependency-audit`). It installs
nothing and checks no rule `build.sh` does not; it exists because an untouched
commit never asks the advisory database again. A red run arrives as GitHub's
failed-workflow notice. GitHub pauses scheduled workflows in a repository
without activity for sixty days; a push re-enables them.

### What is checked here and what only in the CI

| Check                                               | `deploy.sh` here         | CI on every push |
| --------------------------------------------------- | ------------------------ | ---------------- |
| hard gates, build, lint, format, typecheck, units   | yes                      | yes              |
| integration tests (`pnpm test:integration`)         | only with `--full-tests` | yes              |
| styleguide gate (screenshots, axe, keyboard)        | only with `--full-tests` | yes              |
| security lab PR suite (`pnpm security-lab:test`)    | never                    | yes              |
| security lab static checks without images           | never                    | yes              |
| image scans (`pnpm security-lab:static`)            | never (by hand)          | no               |
| OWASP ZAP against the lab (`pnpm security-lab:zap`) | never (by hand)          | no               |
| container broker check (`lab.sh sandbox --pr`)      | never                    | yes, without TeX |
| release suite (`pnpm security-lab:release`)         | never (before a release) | no               |
| a checkout that has never seen this host            | no                       | yes              |

So the CI judges things the deploy does not, and for three weeks in
September and October nobody read its verdict: master was red, the screenshot
baselines were stale, and a real visual regression would have gone through
unseen (issue #192). Two things now carry the verdict to a person:

- **`deploy.sh` shows it.** Step 1 runs `deploy/ci-status.sh`, which reads the
  newest finished (not cancelled) `build.yml` run on master. Green is one line;
  red is a warning with the lines `build.sh` marked `✗` and the run's link. It
  warns and goes on, on purpose: a switch for emergencies would become the
  habit.
- **`exocortex-ci-watch.timer` says it without a deploy.** Every half hour it
  runs `deploy/ci-status.sh --alert` as `johanna` (gh's token). It speaks only
  on a change: once per newly red run, once when master is green again. Since
  issue #211 the message goes through eXocortex first, as an outside client
  of the general route (ADR-135 addendum): `deploy/notify-lib.sh` posts it to
  `http://127.0.0.1:3211/api/me/notify` with the `notify`-only token
  `EXOCORTEX_HOST_NOTIFY_TOKEN`, and it reaches that token's owner on their
  devices and their linked Telegram chat, as far as "Nachrichten von
  Agenten" is on there. The script then waits up to `CI_ALERT_WAIT` seconds
  (60) for `GET /api/me/notify/<id>` to report a device or the chat `sent`.
  When eXocortex does not answer, refuses, answers zero deliveries, or
  reports nothing delivered within the wait, the message goes through
  `hermes send` instead. Waiting because the watch speaks once per change and
  never repeats itself; a message eXocortex delivers late arrives twice,
  which is harmless. `CI_ALERT_VIA=hermes` in the unit skips eXocortex (the
  way back). The last
  judged run sits in `~/.local/state/exocortex/ci-watch.last`; a message
  neither path could
  deliver is retried on the next tick. `journalctl -u exocortex-ci-watch`
  shows every answer and which path took it. The unit is not installed by
  `deploy.sh`; after changing it, `sudo cp deploy/systemd/exocortex-ci-watch.service
/etc/systemd/system/ && sudo systemctl daemon-reload`.

## Operations

```bash
sudo systemctl status  exocortex-api
sudo journalctl -u exocortex-worker -f          # structured JSON logs
curl -s https://exocortex.app/health/ready      # no credentials needed
sudo -u johanna docker compose -f /var/www/exocortex/docker-compose.yml ps
```

Readiness reports each dependency individually:

```json
{ "status": "ok", "checks": { "database": "ok", "redis": "ok", "objectStorage": "ok" } }
```

and answers `503` when any of them is down.

### The Claude Code guard

Issues #422 and #419. Rules in a prompt get lost after a compaction and never
reach a subagent written from memory; this one is enforced. Every Claude Code
session on this host, every subagent of one and every headless `claude -p`
runs `deploy/claude-guard/guard.mjs` before a shell command (`Bash`, and
`Monitor`), before a file write (`Write`, `Edit`, `NotebookEdit`) and before a
command a skill injects (`PreSkillShellCommand`). It refuses:

- getting round the review gate and the push order: setting or exporting an
  `EXOCORTEX_REVIEW_*` variable in any form, a changed PATH, HOME, XDG
  directory, TMPDIR or NODE_OPTIONS (or an emptied environment) where
  `deploy.sh` or `review.mjs` runs, a deploy from a session whose own
  environment already carries a review variable, `--no-verify` (for commit
  also `-n`), `core.hooksPath` through `git -c`, `--config-env` or
  `git config`, `GIT_CONFIG_*`, `GIT_DIR` and friends where git pushes or
  commits, a force push or a deletion on master, a push into the GitHub
  repository from another clone, and `gh pr merge` or a `gh api` call that
  writes refs, contents or merges;
- writing, moving or deleting what the gates and the guard rest on:
  `.last-deployed-sha`, everything under `~/.local/state/exocortex/`,
  `/etc/claude-code/`, the installed guard and push hook, Claude Code's user and project
  settings, the session environment files, the shell's start-up files, the
  global git configuration, `.git/hooks` and `.git/config`, by redirection,
  the usual file commands, inline interpreter code that writes, or the file
  tools. Reading stays allowed;
- root where it touches the gate: the main session (a headless `claude -p`
  included) may use `sudo`, `su`, `doas`, `pkexec`, `runuser`, `sudoedit`,
  `machinectl shell` and `systemd-run` without `--user`, so it can do server
  work (packages, services, system files) without a prompt, also unattended;
  a privileged command is refused when one of its words, or the script it
  reads on stdin, names `/etc/claude-code`, the installed guard or push hook,
  `~/.local/state/exocortex`, `.last-deployed-sha`, `scripts/deploy.sh`,
  `scripts/review*` or an `EXOCORTEX_REVIEW_*` variable, and what it runs
  still passes every other rule. `deploy.sh` is started without sudo; it
  calls sudo itself. A subagent gets no root at all: Claude Code puts an
  `agent_id` on the hook's input inside a subagent and never in the main
  session, and the refusal tells the subagent to hand root work back.
  Docker and Podman get a check of their own, because a container with host
  rights is root by another door: the main session may start one
  (`--privileged`, `--cap-add`, `--device`, `--pid`/`--userns`/`--ipc=host`,
  `--security-opt …unconfined`, the Docker socket mounted), a subagent may
  not. No session may start a container (`run`, `create`, `compose run`)
  where an argument or a mount names one of those gate paths, read-only
  included, or that mounts writable a directory above one (`/`, `/etc`,
  `/usr`, the home directory, the repository, `scripts/`) or another
  protected path, because the container could then write it. The same
  directories read-only stay allowed, as `sudo ls /etc` does, since reading
  the repository into a container is ordinary work. For a container the
  check covers the words of the call that starts it and the sources of its
  mounts: it is a check of the command line, and like the rest of the guard
  it catches mistakes rather than drawing a boundary;
- the habits of #419: `pkill`, `killall`, `kill` with a PID found by pattern,
  `… | xargs kill`, `fuser -k`, `kill` to 0, 1 or a process group; a
  `while`/`until` loop with `sleep` that does not run under `timeout`;
  `pgrep -f` in any loop; `gh run watch` and `gh pr checks --watch` without
  `timeout`; `--commit` with a shortened hash; `tail -f` without `--pid`;
  `sleep infinity`; `rm -r` with a variable, a substitution or paths from
  `xargs`/`find -exec`, and recursive deletion of `/`, the home directory,
  `/var/www`, the repository, a system directory, a glob at the top of one,
  or a directory above a protected path; `git clean -x`.

Each refusal says, in German, why and what the allowed way is, so the agent
can carry on. Waiting goes through `scripts/wait-for.sh` (`pid`, `file`,
`log`, `port`, 600 seconds unless `--timeout` says otherwise, exit 124 when
the time runs out), `tail --pid=<pid> -f /dev/null`, `wait <pid>`, a `for`
loop with a fixed count, or a loop under `timeout 600 bash -c '…'`. A command
the `Monitor` tool runs may wait, because the monitor ends it.

Why an agent cannot switch it off: it is named in Claude Code's managed
settings, the highest settings level, which no user, project, local or
`--settings` value overrides; hooks from every level merge, and
`disableAllHooks` outside the managed settings cannot turn a managed hook
off. Both the settings and the guard are root's and outside the repository,
the guard refuses writes to them, also through a root command that names
them, and the managed settings
leave `allowManagedHooksOnly` unset, so the memory hooks in
`~/.claude/settings.json` keep running beside it. Settings changes reach
running sessions when the file changes.

When it fails: a refusal of the guard's own (a command it cannot read, an
internal error) refuses that one command and says so. A guard that cannot
start or answers after 30 seconds blocks every call it covers
(`onFailure: "block"`) with a visible hook error, so nothing passes silently;
step 14 never installs a copy that does not answer its two test commands.
Should it ever block everything, it is fixed from an ordinary terminal
outside Claude Code: remove or correct `/etc/claude-code/managed-settings.json`
with sudo.

What it is not: a sandbox or a security boundary. It guards against
mistakes and drift, not against an agent set on getting round it: the main
session may use sudo and containers with host rights by decision, and a
root command or container that does not name the gate can still change it. It reads command lines and file paths; what a
program does once it runs is not visible to it, and a shell command cannot be
parsed completely. It closes the known ways round the gates and the known bad
habits, and the review gate, the push hook and the units' own hardening stay
in place behind it. A refusal of ordinary work is a fault in the guard:
report it on #422 rather than working round it. `scripts/claude-guard.test.ts`
(in `pnpm test:gates`) holds the table of commands it must let through and
must refuse, and the self-test of `scripts/wait-for.sh`.

Changing it: edit `deploy/claude-guard/` and its test, then a reviewed
deploy installs it. Nothing in the repository is read at run time.

### The push hook

Issue #422: first live, then pushed, for every commit. Git runs
`/usr/local/lib/exocortex-git-hooks/pre-push` before every push from this
clone, whichever program pushes, because `core.hooksPath` names that
directory. A push that updates `master` goes through only when the commit it
puts there is the live one (`.last-deployed-sha`) or an ancestor of it; a
push that deletes `master` is refused. A refused push sends nothing, not even
the other refs it named. Every other branch and every tag goes through
unchecked, so work in progress can still be shared on a branch of its own.
Without a marker, or with one that names no commit of this repository, the
hook refuses: no live commit, nothing onto master. A linked worktree reads
the marker of the main working tree.

The order therefore is: commit, `bash scripts/deploy.sh`, and the push once
it has reported `<sha> is live`. A refusal says so in German and names that
way.

It is installed and checked by step 14 as root, outside the repository, for
the reason the guard is: the hook that decides a push is the reviewed copy of
a live commit, not a file in the working tree. The setting is this clone's
own (`.git/config`); step 7 stops a deploy when it names anything else, in any
scope, and the guard refuses agents every way of changing the setting or the
installed hook. Should the setting ever be wrong, Johanna removes it by hand
(`git config --show-origin --get-all core.hooksPath` says where), and the
next deploy sets it again. The CI never pushes and never runs the hook.

Changing it: edit `deploy/git-hooks/pre-push` and
`scripts/pre-push-hook.test.ts` (in `pnpm test:gates`: real pushes into a
throwaway remote through the hook, and step 7's reading of the setting), then
a reviewed deploy installs it.

## Backups

Losing PostgreSQL loses documents. Losing the object storage loses attachments
but not documents. Since 2026-11-26 (issue #272) the attachments live in an
external S3 bucket at Hetzner, not in the local MinIO; see "Object storage"
below. Both are covered by `deploy/backup-to-mega.sh`, which runs every six hours from
`exocortex-backup.timer` and writes one folder per run to MEGA under
`/Backups/exocortex/<UTC-Zeitstempel>/`. The automation stack next door is covered
by the same machinery, see "The rest of the host" below.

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

Snapshots from 2026-11-26 to 2026-12-10 carry the whole bucket as
`objects.tar.gz.gpg`, snapshots before 2026-11-26 the raw
`exocortex-minio-data` volume as `uploads.tar.gz.gpg`. Packing that volume
after the switch would have missed every file uploaded since, without a single
error, which is why the snapshot reads the bucket the application writes to,
whichever it is. A run refuses to publish a snapshot whose bucket listing came
back empty while the database lists attachments: that is a wrong bucket or
wrong keys, not an empty deployment.

Everything is encrypted with GPG (symmetric, AES256). The passphrase lives in
`/etc/exocortex/backup-passphrase` (`root:johanna`, `0640`) and in the Second
Brain page "eXocortex-Backups auf MEGA". **Both copies sit on this host. Keep a
third one in a password manager, or a dead machine takes the key with it.**

Retention is pruned on every run and the buckets overlap: the last 8 snapshots,
the newest of each of the last 14 days, of the last 8 weeks and of the last 6
months. That settles at roughly 29 snapshots of about 115 MB each (the database
dump), plus the objects once and whatever was replaced or deleted within the
retention window.

Redis is deliberately absent: it only holds BullMQ queues, which rebuild from the
outbox and the next materialization run.

The deletion register is written after the dump, so it names at least every
deletion the dump has, and it is merged with the plain copy on the host (the
union of every register this host has read), so a register that a restore
shortened is whole again in the next snapshot. It holds hashes and times, no
id, name or address, and is never pruned. A database without the table (older
than the register) adds nothing and fails nothing; a line that is not an entry
fails the run.

### The rest of the host

`deploy/backup-stack-to-mega.sh` does the same for the automation stack in
`/opt/automation-stack`, daily at 02:15 UTC from `automation-stack-backup.timer`,
into `/Backups/automation-stack/<UTC-Zeitstempel>/`. Both scripts share
`deploy/backup-lib.sh`, so the retention arithmetic exists exactly once: a bug in
it deletes backups rather than failing loudly.

| File                 | Contents                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `windmill.dump.gpg`  | scripts, flows, schedules, resources, job history                                                                                                                   |
| `infisical.dump.gpg` | the secret store. Useless on its own: every secret in it is encrypted with `INFISICAL_ENCRYPTION_KEY`, which is why the stack's `.env` travels in the same snapshot |
| `grafana.db.gpg`     | the Grafana sqlite database, copied through the sqlite backup API so a running Grafana cannot tear it                                                               |
| `config.tar.gz.gpg`  | `/opt/automation-stack` without `data/`: compose files, `.env`, `secrets/`, `helpers/`, `scripts/`, `monitoring/`                                                   |

A run is 8.7 MB. Left out: `data/prometheus` and `data/loki` (425 MB of time
series that regenerate themselves and describe a past nobody restores),
`data/windmill-cache`, and the raw postgres data directories the dumps replace.

Hermes is **not** covered here and does not need to be: the user timer
`hermes-backup.timer` has been writing `~/.hermes` state to
`/Backups/hermes-state/` daily since long before this, with a 14-day retention
and its own `~/.hermes/RESTORE.md`. Since 2026-08-12 those archives are encrypted
with the same passphrase, so one key opens everything on MEGA. Its script refuses
to run rather than fall back to a plaintext upload when the passphrase is
unreadable.

### Verification

`exocortex-backup-verify.timer` runs `deploy/backup-restore-test.sh` every Sunday
at 04:30 UTC over both snapshot families. It pulls the newest snapshot back out of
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
  object backup from MEGA once a week,
- Windmill: scripts and schedules,
- Infisical: secrets, projects, users.

A failure in any unit triggers `exocortex-backup-alert@.service`, which sends the
journal tail first through eXocortex (`deploy/notify-lib.sh`, the same
`notify`-only token as the CI watch) and through `hermes send` when eXocortex
does not deliver it (issue #211, ADR-135 addendum). Delivered means reported
`sent`: the script asks `GET /api/me/notify/<id>` every five seconds for up
to `BACKUP_ALERT_WAIT` seconds (90), and only a device or the chat that has
the message counts. Hermes takes over when eXocortex does not answer, refuses,
nobody listens, every target gave up (an unlinked chat, Telegram refusing),
or nothing arrived within the wait (the worker stopped). Only in the last case
can the alert come twice, should eXocortex deliver it after all, and for a
failed backup two messages are better than none. A failed backup can mean a
failing database; then the API refuses or times out within 20 seconds and
Hermes carries it, which is why this path could move. The unit ends the alarm
after five minutes at most (`TimeoutStartSec`); it is installed by hand like
the CI watch: `sudo cp deploy/systemd/exocortex-backup-alert@.service
/etc/systemd/system/ && sudo systemctl daemon-reload`.
`BACKUP_ALERT_VIA=hermes` skips eXocortex. `deploy/backup-alert.sh --test`
sends a message marked as a test along the same path, waiting included,
without a failed unit. `scripts/notify-lib.test.ts` (in `pnpm test:gates`)
plays every branch against a stand-in API and a stand-in Hermes that sends
nothing: sent, pending until the wait is over, failed, refused, nobody
listening, the API gone.
It reads the system journal through the `systemd-journal` group the unit adds
(`SupplementaryGroups`), not through sudo, so it runs with `NoNewPrivileges`.
The stack snapshot cannot: it reads root-only files of `/opt/automation-stack`
through sudo.

`EXOCORTEX_HOST_NOTIFY_TOKEN` is a token of the person who should hear the
alerts (here Johanna's, named "Host-Alarme (CI, Backup)", scope `notify`
only), kept in Infisical (project `Exocortex`, `prod`, `/`) and merged into
`.env` by the nightly sync, which restarts nothing for it: the scripts read it
each time they run, inside their own process, and hand it to curl on stdin.
Rotating it is: revoke it under Einstellungen → Verbindungen, create a new one
with "Nur Nachrichten an mich", put it into Infisical, `sudo systemctl start
exocortex-infisical-sync.service`. It is not in `.env.example`, because no
application process reads it.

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

A snapshot from 2026-11-26 to 2026-12-10 holds `objects.tar.gz.gpg` instead:
decrypt it like the dump and pass the file, `deploy/backup-restore-objects.sh
objects.tar.gz`. A snapshot from before 2026-11-26 holds `uploads.tar.gz.gpg`, the raw MinIO
volume. It goes back into the volume with MinIO stopped
(`docker run --rm -v exocortex-minio-data:/data -v "$PWD:/in" alpine sh -c 'rm -rf /data/* && tar xzf /in/uploads.tar.gz -C /data'`),
and from there into the external bucket with the same `mc mirror` as below.

Restoring the database is enough to get the documents back; the attachments are
independent and can follow later. Open editing sessions must be reconnected
afterwards: the collaboration server holds a Yjs document in memory that no
longer matches the database (ADR-016).

## Object storage

Since 2026-11-26 (issue #272, step 1) attachments, previews and rendered files
live in an external S3 bucket at Hetzner Object Storage (EU), not
on this host's disk. The application only knows the `S3_*` variables in `.env`;
endpoint, bucket and keys are on the Brain page "Hetzner Object Storage
(eXocortex)" and nowhere in this repository. Path style or virtual-hosted style
both work there; the deployment uses `S3_FORCE_PATH_STYLE=false` and the
location as `S3_REGION`.

The local MinIO (`exocortex-minio`, volume `exocortex-minio-data`) keeps running
with the state of the switch and is the way back. Its credentials are
`MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` in `.env`, deliberately apart from
`S3_*`: the compose file falls back to `S3_*` only when they are empty, and with
`S3_*` naming the external bucket the next `docker compose up` would otherwise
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
# 3. bash scripts/deploy.sh (or restart the four units)
```

Switching to another provider is the same move the other way round: `mc
mirror` from the current bucket into the new one, compare both (count, sizes,
SHA-256 per object), change `S3_*`, roll out, and mirror once more for whatever
arrived between the copy and the restart. Nothing needs the old bucket to be
empty or gone.

## Before making the deployment public

1. Remove the `auth_basic` lines from the nginx vhost.
2. Set `requireEmailVerification: true` in `packages/auth/src/auth.ts`.
3. Re-check the rate limits in the same file for the expected traffic.
4. Add a `SECURITY.md` with a contact address.
5. Review `docs/security.md` end to end.
