"""Two fetches share nothing: no directory, no cookie, no storage (issue #407)."""

from __future__ import annotations

import os
import sys
import tempfile
import textwrap
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import server

HERE = os.path.dirname(os.path.abspath(__file__))


class ProcessIsolationTests(unittest.TestCase):
    """Without a browser: what one request leaves behind is gone for the next."""

    def setUp(self) -> None:
        handle, self.script = tempfile.mkstemp(suffix=".py")
        with os.fdopen(handle, "w") as file:
            file.write(
                textwrap.dedent(
                    """
                    import json, os, sys
                    sys.stdin.read()
                    home = os.environ["HOME"]
                    found = sorted(os.listdir(home))
                    open(os.path.join(home, "cookie-jar"), "w").write("seen")
                    print(json.dumps({"home": home, "found": found, "cwd": os.getcwd()}))
                    """
                )
            )

    def tearDown(self) -> None:
        os.unlink(self.script)

    def test_every_request_starts_in_an_empty_directory_that_is_removed(self) -> None:
        first_status, first = server.run_isolated("https://example.org/", 5000, self.script)
        second_status, second = server.run_isolated("https://example.org/", 5000, self.script)
        self.assertEqual((first_status, second_status), (200, 200))
        self.assertEqual(first["found"], [])
        self.assertEqual(second["found"], [])
        self.assertNotEqual(first["home"], second["home"])
        self.assertEqual(first["cwd"], first["home"])
        self.assertFalse(os.path.exists(first["home"]))
        self.assertFalse(os.path.exists(second["home"]))


class _Origin(BaseHTTPRequestHandler):
    secret_hits = 0

    def log_message(self, *_: object) -> None:
        pass

    def do_GET(self) -> None:  # noqa: N802
        if self.path.startswith("/secret"):
            type(self).secret_hits += 1
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"secret")
            return
        cookie = "cookie-present" if "seen=1" in (self.headers.get("Cookie") or "") else "cookie-absent"
        port = self.server.server_address[1]
        body = f"""<!doctype html><html><head><title>probe</title></head><body>
<p id="c">{cookie}</p><p id="s"></p>
<script>
  var had = localStorage.getItem('k') ? 'storage-present' : 'storage-absent';
  localStorage.setItem('k', '1');
  document.getElementById('s').textContent = had;
  fetch('http://localhost:{port}/secret').catch(function () {{}});
</script></body></html>""".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Set-Cookie", "seen=1; Max-Age=3600; Path=/")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@unittest.skipUnless(
    os.environ.get("STEALTH_FETCH_BROWSER_TESTS") == "1", "needs the browser in the image"
)
class BrowserIsolationTests(unittest.TestCase):
    def setUp(self) -> None:
        _Origin.secret_hits = 0
        self.origin = ThreadingHTTPServer(("127.0.0.1", 0), _Origin)
        threading.Thread(target=self.origin.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.origin.server_address[1]}/page"
        self.probe = os.path.join(HERE, "isolation_probe.py")

    def tearDown(self) -> None:
        self.origin.shutdown()
        self.origin.server_close()

    def test_two_fetches_share_no_cookie_and_no_storage(self) -> None:
        results = [server.run_isolated(self.url, 30_000, self.probe) for _ in range(2)]
        for status, result in results:
            self.assertEqual(status, 200, result)
            self.assertIn("cookie-absent", result["markdown"])
            self.assertIn("storage-absent", result["markdown"])

    def test_a_script_cannot_reach_loopback_by_name(self) -> None:
        status, result = server.run_isolated(self.url, 30_000, self.probe)
        self.assertEqual(status, 200, result)
        self.assertGreaterEqual(result["refusedRequests"], 1)
        self.assertEqual(_Origin.secret_hits, 0)


if __name__ == "__main__":
    sys.exit(unittest.main())
