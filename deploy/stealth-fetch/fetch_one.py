"""One fetch in one fresh process (issue #407).

`server.py` starts this script once per request with its own empty temporary
directory as HOME and TMPDIR, writes the request to stdin and reads one JSON
line from stdout. The browser profile Scrapling creates lives in that directory,
and the server deletes it when this process is gone: nothing a page stored, no
cookie, no cache entry and no service worker, can reach the next request.

The browser's only way out is `guard_proxy.GuardProxy`, started here on
loopback for this one session.
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
import threading
import time
from typing import Any, Optional
from urllib.parse import urljoin, urlsplit

from guard_proxy import GuardPolicy, GuardProxy

MAX_LINKS = 50
MAX_MARKDOWN_CHARS = 1_000_000

# What a bot check looks like, read from the title and the start of the text
# the way `packages/ai/src/bot-challenge.ts` reads them. Not the raw HTML: a
# page that got through still carries Cloudflare's script tags.
CHALLENGE_MARKERS = (
    re.compile(r"^\s*just a moment", re.I),
    re.compile(r"checking (if the site connection is secure|your browser)", re.I),
    re.compile(r"performing security verification", re.I),
    re.compile(r"verify(ing)? (that )?you are (a )?human", re.I),
    re.compile(r"enable javascript and cookies to continue", re.I),
    re.compile(r"attention required!? \| cloudflare", re.I),
)


def looks_blocked(status: Optional[int], title: Optional[str], markdown: str) -> bool:
    head = f"{title or ''}\n{markdown[:4000]}"
    if any(marker.search(head) for marker in CHALLENGE_MARKERS):
        return True
    return status in (403, 429) and len(markdown.strip()) < 2000


class ProxyThread:
    """The guard proxy on its own event loop, beside the synchronous browser."""

    def __init__(self, policy: Optional[GuardPolicy] = None) -> None:
        self.proxy = GuardProxy(policy)
        self._loop = asyncio.new_event_loop()
        self._ready = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        asyncio.set_event_loop(self._loop)
        self._loop.run_until_complete(self.proxy.start())
        self._ready.set()
        self._loop.run_forever()

    def __enter__(self) -> "ProxyThread":
        self._thread.start()
        if not self._ready.wait(10):
            raise RuntimeError("guard proxy did not start")
        return self

    def __exit__(self, *_: object) -> None:
        asyncio.run_coroutine_threadsafe(self.proxy.close(), self._loop).result(5)
        self._loop.call_soon_threadsafe(self._loop.stop)
        self._thread.join(5)


def _text(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _links(page: Any, base: str) -> list[dict[str, str]]:
    links: list[dict[str, str]] = []
    seen: set[str] = set()
    for anchor in page.css("a[href]"):
        href = anchor.attrib.get("href", "").strip()
        if not href or href.startswith(("#", "javascript:", "mailto:", "tel:", "data:")):
            continue
        absolute = urljoin(base, href)
        if urlsplit(absolute).scheme not in ("http", "https") or absolute in seen:
            continue
        seen.add(absolute)
        links.append({"url": absolute, "text": " ".join(str(anchor.text or "").split())[:200]})
        if len(links) >= MAX_LINKS:
            break
    return links


def fetch(url: str, timeout_ms: int, policy: Optional[GuardPolicy] = None) -> dict[str, Any]:
    """Renders one address through the guard proxy and returns what the API reads."""
    from scrapling.fetchers import StealthyFetcher

    started = time.monotonic()
    with ProxyThread(policy) as guard:
        try:
            page = StealthyFetcher.fetch(
                url,
                headless=True,
                solve_cloudflare=True,
                network_idle=True,
                google_search=True,
                disable_resources=False,
                block_webrtc=True,
                timeout=timeout_ms,
                proxy=f"http://127.0.0.1:{guard.proxy.port}",
            )
        except Exception as error:  # noqa: BLE001 -- reported, never raised past here
            host = (urlsplit(url).hostname or "").lower()
            stats = guard.proxy.stats
            if host in stats.refused_hosts:
                return {"error": "address_refused", "refusedRequests": stats.refused}
            return {
                "error": "fetch_failed",
                "detail": f"{type(error).__name__}: {error}"[:300],
                "refusedRequests": stats.refused,
            }
        stats = guard.proxy.stats
        final_url = _text(getattr(page, "url", None)) or url
        status = getattr(page, "status", None)
        if (urlsplit(final_url).hostname or "").lower() in stats.refused_hosts:
            return {"error": "address_refused", "refusedRequests": stats.refused}
        markdown = page.markdown(main_content_only=True) or ""
        title_node = page.css("title")
        title = _text(title_node[0].text) if title_node else None
        description = page.css('meta[name="description"]')
        code = status if isinstance(status, int) else None
        return {
            "status": code,
            "finalUrl": final_url,
            "title": title,
            "description": _text(description[0].attrib.get("content")) if description else None,
            "markdown": markdown[:MAX_MARKDOWN_CHARS],
            "links": _links(page, final_url),
            "blocked": looks_blocked(code, title, markdown),
            "refusedRequests": stats.refused,
            "tookMs": int((time.monotonic() - started) * 1000),
        }


def main() -> int:
    request = json.loads(sys.stdin.read())
    result = fetch(str(request["url"]), int(request["timeoutMs"]))
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
