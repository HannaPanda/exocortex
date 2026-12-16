"""A `fetch_one.py` stand-in for the browser test in `test_isolation.py`.

It runs the real fetch, with one difference: the literal 127.0.0.1 counts as
public, so a page served by the test itself can be loaded offline. A *name*
for loopback (`localhost`) is still refused, which is how the test sees that
a script's request leaves through the guard too.
"""

from __future__ import annotations

import json
import sys

from fetch_one import fetch
from guard_proxy import GuardPolicy


class LiteralLoopbackOnly(GuardPolicy):
    async def resolve(self, host: str, port: int) -> str:
        if host == "127.0.0.1":
            return host
        return await super().resolve(host, port)


if __name__ == "__main__":
    request = json.loads(sys.stdin.read())
    result = fetch(str(request["url"]), int(request["timeoutMs"]), LiteralLoopbackOnly())
    sys.stdout.write(json.dumps(result) + "\n")
