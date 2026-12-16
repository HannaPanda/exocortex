"""The stealth fetch service: one address in, the rendered page out (issue #407).

    GET  /health                      -> {"ok": true, "running": n, "limit": n}
    POST /fetch {"url", "timeoutMs"}  -> {"status", "finalUrl", "title", "description",
                                          "markdown", "links", "blocked",
                                          "refusedRequests", "tookMs"}

Errors are JSON with an `error` word: `bad_request` (400), `address_refused`
(403), `fetch_failed` (502), `busy` (503), `timeout` (504).

What this service never has: a profile, a login, a cookie jar that outlives a
request, a volume, or a second task. Every request runs `fetch_one.py` as a new
process in a new empty directory, killed with its whole process group when it
overruns, and the directory is removed afterwards. eXocortex checks the address
before it calls and the final address after (ADR-033); in here the guard proxy
and the host firewall keep every connection the browser opens on the public
internet (see the ADR for issue #407).
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("STEALTH_FETCH_PORT", "8080"))
MAX_CONCURRENT = max(1, int(os.environ.get("STEALTH_FETCH_MAX_CONCURRENT", "1")))
# How long a request may wait for a free browser before it is told `busy`.
QUEUE_WAIT_S = float(os.environ.get("STEALTH_FETCH_QUEUE_WAIT_S", "20"))
MIN_TIMEOUT_MS = 5_000
MAX_TIMEOUT_MS = 90_000
DEFAULT_TIMEOUT_MS = 45_000
MAX_BODY_BYTES = 16 * 1024
# Time the child gets beyond the page timeout for starting and closing Chromium.
GRACE_S = 15

_slots = threading.BoundedSemaphore(MAX_CONCURRENT)
_running_lock = threading.Lock()
_running = 0


def run_isolated(url: str, timeout_ms: int, script: Optional[str] = None) -> tuple[int, dict[str, Any]]:
    """Runs one fetch in a fresh process and a fresh directory, then removes both."""
    workdir = tempfile.mkdtemp(prefix="fetch-")
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": workdir,
        "TMPDIR": workdir,
        "XDG_CONFIG_HOME": workdir,
        "XDG_CACHE_HOME": workdir,
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONPATH": HERE,
    }
    for key in ("PLAYWRIGHT_BROWSERS_PATH", "LANG"):
        if key in os.environ:
            env[key] = os.environ[key]
    try:
        process = subprocess.Popen(
            [sys.executable, script or os.path.join(HERE, "fetch_one.py")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=workdir,
            env=env,
            start_new_session=True,
        )
        try:
            stdout, _ = process.communicate(
                json.dumps({"url": url, "timeoutMs": timeout_ms}).encode(),
                timeout=timeout_ms / 1000 + GRACE_S,
            )
        except subprocess.TimeoutExpired:
            _kill_group(process)
            return 504, {"error": "timeout"}
        finally:
            # Chromium's helpers share the group; none of them outlives the request.
            _kill_group(process)
        result = _last_json_line(stdout)
        if result is None:
            return 502, {"error": "fetch_failed", "detail": f"worker exited with {process.returncode}"}
        error = result.get("error")
        if error == "address_refused":
            return 403, result
        if error is not None:
            return 502, result
        return 200, result
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _kill_group(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    try:
        process.wait(5)
    except subprocess.TimeoutExpired:
        pass


def _last_json_line(stdout: bytes) -> Optional[dict[str, Any]]:
    for line in reversed(stdout.decode("utf-8", "replace").splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if isinstance(value, dict):
                return value
    return None


def parse_request(body: bytes) -> tuple[str, int]:
    payload = json.loads(body.decode("utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("body is not an object")
    url = payload.get("url")
    if not isinstance(url, str) or not url.startswith(("http://", "https://")) or len(url) > 2000:
        raise ValueError("url must be an http or https address")
    timeout = payload.get("timeoutMs", DEFAULT_TIMEOUT_MS)
    if not isinstance(timeout, int):
        raise ValueError("timeoutMs must be an integer")
    return url, min(max(timeout, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)


class Handler(BaseHTTPRequestHandler):
    server_version = "stealth-fetch"
    sys_version = ""

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # The request line carries no address (POST body), so it may be logged.
        sys.stderr.write("%s\n" % (format % args))

    def _send(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/health":
            self._send(404, {"error": "not_found"})
            return
        self._send(200, {"ok": True, "running": _running, "limit": MAX_CONCURRENT})

    def do_POST(self) -> None:  # noqa: N802
        global _running
        if self.path != "/fetch":
            self._send(404, {"error": "not_found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY_BYTES:
            self._send(400, {"error": "bad_request", "detail": "body size"})
            return
        try:
            url, timeout_ms = parse_request(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError) as error:
            self._send(400, {"error": "bad_request", "detail": str(error)[:200]})
            return
        if not _slots.acquire(timeout=QUEUE_WAIT_S):
            self._send(503, {"error": "busy"})
            return
        try:
            with _running_lock:
                _running += 1
            status, payload = run_isolated(url, timeout_ms)
        finally:
            with _running_lock:
                _running -= 1
            _slots.release()
        self._send(status, payload)


def main() -> None:
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    sys.stderr.write(f"stealth-fetch listening on {PORT}, {MAX_CONCURRENT} at a time\n")
    server.serve_forever()


if __name__ == "__main__":
    main()
