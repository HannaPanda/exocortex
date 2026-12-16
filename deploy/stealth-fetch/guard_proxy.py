"""The proxy every connection of the stealth browser goes through (issue #407).

The browser in this container resolves names itself and follows redirects,
scripts, frames and subresources on its own. eXocortex checks the address it
asked for and the one the browser ended up at (ADR-033), but between those two
the page decides what is loaded. So the browser is started with this proxy as
its only way out: Chromium hands every request to it, with the host name rather
than an address, and the proxy resolves the name, judges *every* address it
got, and dials exactly the one it judged. The check and the dial are one step,
which is what `publicOnlyLookup` does for the API's own requests
(`packages/ai/src/public-address.ts`): a name that answers publicly to one
lookup and privately to the next has no second lookup to win.

The host's firewall drops the same ranges for the whole bridge this container
sits on. That is the layer that still holds if the browser itself were made to
ignore its proxy; this one is what makes a refusal visible and counted.

Standard library only, on purpose: this file is the part of the image that has
to be read to trust it.
"""

from __future__ import annotations

import asyncio
import ipaddress
import socket
from dataclasses import dataclass, field
from typing import Awaitable, Callable, Optional
from urllib.parse import urlsplit

# IPv4 ranges that are not globally routable, the same list as BLOCKED_IPV4 in
# packages/ai/src/public-address.ts, line for line against RFC 6890.
BLOCKED_IPV4 = tuple(
    ipaddress.ip_network(cidr)
    for cidr in (
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
    )
)

# Headers that describe the hop to the proxy and must not travel further.
HOP_HEADERS = frozenset(
    {
        b"proxy-connection",
        b"proxy-authorization",
        b"connection",
        b"keep-alive",
        b"te",
        b"trailer",
        b"upgrade",
    }
)

MAX_HEADER_BYTES = 64 * 1024
CONNECT_TIMEOUT_S = 15.0


def is_public_ipv4(address: str) -> bool:
    """True only for a dotted IPv4 address outside every blocked range."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    if not isinstance(ip, ipaddress.IPv4Address):
        return False
    return not any(ip in network for network in BLOCKED_IPV4)


Resolver = Callable[[str, int], Awaitable[list[str]]]


async def system_resolver(host: str, port: int) -> list[str]:
    """IPv4 addresses of a name. This container's bridge carries no IPv6."""
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(host, port, family=socket.AF_INET, type=socket.SOCK_STREAM)
    return [info[4][0] for info in infos]


class Refused(Exception):
    """An address the proxy will not dial."""


@dataclass
class GuardPolicy:
    """Decides which address a host name may be dialled at."""

    resolver: Resolver = system_resolver

    async def resolve(self, host: str, port: int) -> str:
        host = host.strip().rstrip(".").lower()
        if host.startswith("[") and host.endswith("]"):
            host = host[1:-1]
        if not host:
            raise Refused("no host")
        if not 1 <= port <= 65535:
            raise Refused("bad port")
        try:
            literal = ipaddress.ip_address(host)
        except ValueError:
            literal = None
        if literal is not None:
            if is_public_ipv4(host):
                return host
            raise Refused("private or unroutable address")
        try:
            addresses = await self.resolver(host, port)
        except (OSError, socket.gaierror) as error:
            # A name that does not resolve out here is the common shape of an
            # internal one; "unknown" means "no".
            raise Refused("does not resolve") from error
        if not addresses:
            raise Refused("does not resolve")
        # Every record, not the first: the connection gets the one judged.
        if not all(is_public_ipv4(address) for address in addresses):
            raise Refused("resolves to a private address")
        return addresses[0]


@dataclass
class GuardStats:
    """What one browser session asked for, without what it read."""

    refused_hosts: set[str] = field(default_factory=set)
    refused: int = 0
    allowed: int = 0


def split_host_port(authority: str, default_port: int) -> tuple[str, int]:
    authority = authority.strip()
    if authority.startswith("["):
        end = authority.find("]")
        if end == -1:
            raise Refused("malformed authority")
        host = authority[: end + 1]
        rest = authority[end + 1 :]
        if rest.startswith(":"):
            return host, int(rest[1:])
        return host, default_port
    if authority.count(":") == 1:
        host, port = authority.split(":")
        return host, int(port)
    return authority, default_port


async def _pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while True:
            chunk = await reader.read(64 * 1024)
            if not chunk:
                break
            writer.write(chunk)
            await writer.drain()
    except (ConnectionError, asyncio.CancelledError, OSError):
        pass
    finally:
        try:
            writer.close()
        except (ConnectionError, OSError):
            pass


async def _read_head(reader: asyncio.StreamReader) -> Optional[bytes]:
    try:
        head = await reader.readuntil(b"\r\n\r\n")
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
        return None
    if len(head) > MAX_HEADER_BYTES:
        return None
    return head


def _refuse(writer: asyncio.StreamWriter, status: bytes = b"403 Forbidden") -> None:
    writer.write(b"HTTP/1.1 " + status + b"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")


class GuardProxy:
    """An HTTP proxy for one browser session, listening on loopback only."""

    def __init__(self, policy: Optional[GuardPolicy] = None) -> None:
        self.policy = policy or GuardPolicy()
        self.stats = GuardStats()
        self._server: Optional[asyncio.base_events.Server] = None

    @property
    def port(self) -> int:
        assert self._server is not None
        return self._server.sockets[0].getsockname()[1]

    async def start(self) -> None:
        self._server = await asyncio.start_server(
            self._handle, host="127.0.0.1", port=0, limit=MAX_HEADER_BYTES * 2
        )

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()

    async def _dial(self, host: str, port: int) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        try:
            address = await self.policy.resolve(host, port)
        except Refused:
            self.stats.refused += 1
            self.stats.refused_hosts.add(host.strip("[]").lower())
            raise
        self.stats.allowed += 1
        return await asyncio.wait_for(asyncio.open_connection(address, port), CONNECT_TIMEOUT_S)

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            head = await _read_head(reader)
            if head is None:
                return
            request_line, _, rest = head.partition(b"\r\n")
            parts = request_line.split(b" ")
            if len(parts) != 3:
                _refuse(writer, b"400 Bad Request")
                return
            method, target, version = parts
            if method.upper() == b"CONNECT":
                await self._tunnel(target.decode("latin-1"), reader, writer)
            else:
                await self._forward(method, target.decode("latin-1"), version, rest, reader, writer)
        except Refused:
            _refuse(writer)
        except (OSError, asyncio.TimeoutError, ValueError):
            _refuse(writer, b"502 Bad Gateway")
        finally:
            try:
                await writer.drain()
                writer.close()
            except (ConnectionError, OSError):
                pass

    async def _tunnel(
        self, authority: str, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        host, port = split_host_port(authority, 443)
        upstream_reader, upstream_writer = await self._dial(host, port)
        writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        await writer.drain()
        await asyncio.gather(_pipe(reader, upstream_writer), _pipe(upstream_reader, writer))

    async def _forward(
        self,
        method: bytes,
        target: str,
        version: bytes,
        header_block: bytes,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        url = urlsplit(target)
        if url.scheme != "http" or not url.netloc:
            raise Refused("only absolute http URLs")
        host, port = split_host_port(url.netloc.rpartition("@")[2], 80)
        upstream_reader, upstream_writer = await self._dial(host, port)
        path = url.path or "/"
        if url.query:
            path += "?" + url.query
        headers = [
            line
            for line in header_block.split(b"\r\n")
            if line and line.split(b":", 1)[0].strip().lower() not in HOP_HEADERS
        ]
        # One request per connection: a browser may reuse a proxy connection for
        # another host, and this one is bound to the host it was dialled for.
        headers.append(b"Connection: close")
        upstream_writer.write(
            method + b" " + path.encode("latin-1") + b" " + version + b"\r\n"
            + b"\r\n".join(headers) + b"\r\n\r\n"
        )
        await upstream_writer.drain()
        await asyncio.gather(_pipe(reader, upstream_writer), _pipe(upstream_reader, writer))
