# ADR-130: A stealth fetch is a second browser with no memory

- Status: accepted
- Date: 2026-12-16
- Issue: #407
- Builds on: ADR-030 (foreign text), ADR-033 (web research through REST, the
  address check), ADR-037 (a clip reads its page the same way)

## Context

Web research reads a page with Steel (ADR-033). A growing share of sites sit
behind a bot check, Cloudflare's above all, and answer a browser they do not
trust with "Just a moment...", a Turnstile box or a bare 403. Steel renders
that page faithfully, so a run gets the challenge as text and either reports
that the site said nothing or, worse, summarises the challenge.

A browser that passes these checks exists: Scrapling's `StealthyFetcher`, which
drives a patched Chromium (patchright) with a plausible fingerprint and clicks
the Turnstile box when one appears. A tool outside eXocortex on this host uses
it, next to a persistent, logged-in browser profile. That profile is exactly what must not
come along: anything a model can point at an address must not carry a login,
a cookie or a stored session, because the page decides what that browser
does next.

## Decision

**1. The stealth browser is its own service, reached over REST from the API.**

`deploy/stealth-fetch` is a small image of this repository: `server.py`
answers `POST /fetch {url, timeoutMs}` with the rendered page as Markdown,
the final address, the status, a `blocked` flag and the number of connections
its guard refused. `packages/ai/src/stealth-fetch.ts` is the typed client,
`STEALTH_FETCH_BASE_URL` the address, and `apps/api/src/research` decides when
to call it, as for Steel: no MCP client in the worker, one route for the
browser, the built-in AI and MCP alike (ADR-014, ADR-025). Nothing of the
service is imported into `apps/` or `packages/` (rule 14); the API talks to it
over HTTP and nothing else.

**2. It has no memory.**

Every request is a new process (`fetch_one.py`) in a new, empty directory on a
tmpfs, which is that process's HOME, TMPDIR and browser profile. The process
group is killed when the request is answered or overruns, and the directory is
deleted. There is no volume and no login, and no cookie, cache entry, local
storage or service worker reaches the next request. The container runs as an
unprivileged user with a read-only root, no capabilities, `no-new-privileges`,
1 GiB of memory, two CPUs and one browser at a time; a second request waits up
to 20 seconds and is then told `busy`. The build runs the service's tests,
including two real browser fetches that must not see each other's cookie or
storage, so an image that breaks this is never tagged.

**3. `mode` chooses the browser, and `auto` tries Steel first.**

`exo_web_fetch` and `POST /api/workspaces/:id/research/fetch` take `mode`:
`standard` (Steel), `stealth` (the service), `auto` (the default). `auto`
asks the service once more only when `looksLikeBotChallenge` reads Steel's
answer as a bot check: the challenge's own words in the title or the first
lines, or a short 403 or 429. The answer names the browser it came from
(`mode`), the renders it cost (`attempts`), whether it is still a challenge
(`challenge`) and what happened about the stealth browser as one word
(`stealth`: `not_needed`, `used`, `switched_off`, `not_configured`,
`unavailable`, `failed`). A clip with `fetchPage` reads the same way
(ADR-037).

**4. A second render is a fetch of its own.**

The worker counts `attempts` against `ai.webResearchMaxFetchesPerRun`
(`apps/worker/src/tool-gate.ts`). On the last unit of a run's budget it sends
`auto` as `standard`, so a run never renders more pages than it may. An
explicit `stealth` stays: that is still one render.

**5. Switched off by default, and a workspace may only switch it off.**

`ai.webStealthFetchEnabled` is workspace-scoped and in `SETTING_CEILINGS`,
default `false`, like `ai.webResearchEnabled` (ADR-023). A deployment without
the service is unchanged, and one with it decides once whether getting past
a site's bot check is something its AI does. When the setting is off or no
service is configured, `auto` keeps Steel's answer and says why;
`mode: "stealth"` answers `web_research_unavailable`.

**6. When the service fails, Steel's answer still comes back.**

A service that is down, busy or too slow is `unavailable`, a page that did
not load there either is `failed`; in both cases `auto` returns Steel's
answer with `challenge: true`, the word for why, and a warning in the log. A
run never hangs on the second browser and never loses the first answer.

**7. The text stays foreign.**

Nothing about trust changes: the answer of `exo_web_fetch` carries
`untrustedOutput: 'web'` whichever browser produced it, so it is fenced and
closes writing for the rest of the run (ADR-030).

## Where the address guarantee rests

Three layers, and the guarantee is the conjunction of the last two.

1. **The API checks the address before and after**, exactly as for Steel:
   `checkPublicAddress` on the requested address before the service sees it,
   and again on the final address the service reports. These give the early,
   well-worded refusals (`web_address_refused`).
2. **The guard proxy inside the container** (`guard_proxy.py`) is the only way
   out the browser is given. Chromium hands it every connection with a host
   name, not an address, the page's own redirects, frames, scripts, fetches
   and WebSockets included, and loopback too (Playwright proxies loopback
   unless told otherwise; a browser test proves that a script's request to
   `localhost` is refused). The proxy resolves the name, requires _every_
   IPv4 record to be public by the same ranges as `public-address.ts`, and
   dials exactly the address it judged, so a name that answers publicly once
   and privately the next time has no second lookup to win. WebRTC is held to
   the proxy (`block_webrtc`). A refusal is counted and reported, and the API
   logs the count.
3. **The host firewall**, the same arrangement as Steel's since #185: the
   service sits alone on its own bridge `br-stealth`, `DOCKER-USER` drops every
   new connection from it to a private, loopback, link-local, CGNAT, multicast
   or reserved address, and ufw denies it the host. This is what still holds
   if the browser process were made to ignore its proxy. The bridge carries no
   IPv6, so there is no second address family to fence.

Layer 2 lives in this repository and is tested at every image build; layer 3
is host configuration (`/etc/ufw/after.rules`), described in
`deploy/README.md`. A deployment that runs the image without the firewall
still has layers 1 and 2.

## Licences

Checked in the built image on 2026-12-16 (`importlib.metadata`):

- Scrapling 0.4.15: BSD-3-Clause.
- patchright 1.62.3 and playwright 1.63.0: Apache-2.0. The Chromium build
  patchright downloads: BSD-3-Clause, with the third-party licences Chromium
  ships.
- browserforge 1.2.4, apify-fingerprint-datapoints 0.15.0, frostwork 0.2.2:
  Apache-2.0.
- curl_cffi, anyio, beautifulsoup4, soupsieve, markdownify, pyee, six, pip,
  cffi (MIT-0), greenlet (MIT and PSF-2.0): MIT family.
- lxml, cssselect, w3lib, Protego, msgspec, click, idna, pycparser: BSD-3-Clause.
- orjson: Apache-2.0 or MIT (with MPL-2.0 parts); certifi: MPL-2.0;
  typing_extensions: PSF-2.0.
- tld 0.13.2: MPL-1.1 or GPL-2.0-only or LGPL-2.1-or-later; used under MPL-1.1.
- The base image (Debian bookworm, Python 3.12) and the libraries
  `patchright install --with-deps` adds: the usual Debian licences, some of
  them GPL and LGPL, as in any Debian container.

Advisories: the pins were checked against OSV on 2026-12-16. pip is removed
from the image once the packages are in, which takes its advisories with it.
orjson 3.13.0 has open advisories and no fixed release yet; it is updated with
the next pin change that has one. The dependency gate names
`requirements.txt` as not scanned, with this reason, because its scanner reads
npm lockfiles only.

Camoufox, which the issue names, is not used: Scrapling 0.4 replaced it with
patchright in `StealthyFetcher`, and the configuration taken over is the one
that works today. None of this enters `apps/` or `packages/`; the service is a
separate program the API calls over HTTP, which is why no copyleft term above
reaches the combined work (rule 14).

## Consequences

- Pages behind a Cloudflare interstitial that Steel cannot read arrive as
  text (measured 2026-12-16: nowsecure.nl). A managed Turnstile challenge
  from a datacentre address can still win (scrapingcourse.com's demo did); the
  answer then says `challenge: true` and `stealth: used`.
- A run that meets bot checks spends its fetch budget twice as fast. That is
  the price of the second browser, and it is visible in the answer.
- The image is about 1.7 GB and is built on the host; it is not pulled.
- The persistent, logged-in browser outside eXocortex stays outside. No
  setting, route or tool reaches it, and this service has nothing to log in
  with.
