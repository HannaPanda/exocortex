"""The guard proxy refuses every private target, however it is asked for (issue #407)."""

from __future__ import annotations

import asyncio
import unittest

from guard_proxy import GuardPolicy, GuardProxy, Refused, is_public_ipv4


def fake_resolver(table: dict[str, list[str]]):
    async def resolve(host: str, _port: int) -> list[str]:
        if host not in table:
            raise OSError("NXDOMAIN")
        return table[host]

    return resolve


NAMES = {
    "public.example": ["93.184.215.14"],
    "rebinding.example": ["93.184.215.14", "127.0.0.1"],
    "internal.example": ["10.1.2.3"],
    "docker.example": ["172.30.0.2"],
    "metadata.example": ["169.254.169.254"],
}


class AddressTests(unittest.TestCase):
    def test_private_ranges_are_not_public(self) -> None:
        for address in (
            "127.0.0.1",
            "10.0.0.1",
            "172.17.0.1",
            "172.30.1.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.0.8",
        ):
            with self.subTest(address=address):
                self.assertFalse(is_public_ipv4(address))

    def test_public_addresses_are_public(self) -> None:
        for address in ("93.184.215.14", "1.1.1.1", "8.8.8.8"):
            with self.subTest(address=address):
                self.assertTrue(is_public_ipv4(address))

    def test_ipv6_and_garbage_are_refused(self) -> None:
        for address in ("::1", "::ffff:127.0.0.1", "2606:4700::1", "not-an-ip", ""):
            with self.subTest(address=address):
                self.assertFalse(is_public_ipv4(address))


class PolicyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.policy = GuardPolicy(resolver=fake_resolver(NAMES))

    async def test_public_name_is_dialled_at_the_judged_address(self) -> None:
        self.assertEqual(await self.policy.resolve("public.example", 443), "93.184.215.14")
        self.assertEqual(await self.policy.resolve("PUBLIC.example.", 443), "93.184.215.14")

    async def test_private_targets_are_refused(self) -> None:
        for host in (
            "rebinding.example",
            "internal.example",
            "docker.example",
            "metadata.example",
            "unknown.example",
            "127.0.0.1",
            "10.0.0.1",
            "[::1]",
            "::ffff:7f00:1",
            "localhost",
            "",
        ):
            with self.subTest(host=host):
                with self.assertRaises(Refused):
                    await self.policy.resolve(host, 443)


async def _exchange(port: int, request: bytes) -> bytes:
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    writer.write(request)
    await writer.drain()
    answer = await asyncio.wait_for(reader.read(4096), 5)
    writer.close()
    return answer


class ProxyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.proxy = GuardProxy(GuardPolicy(resolver=fake_resolver(NAMES)))
        await self.proxy.start()

    async def asyncTearDown(self) -> None:
        await self.proxy.close()

    async def test_connect_to_a_private_name_is_refused(self) -> None:
        answer = await _exchange(
            self.proxy.port, b"CONNECT internal.example:443 HTTP/1.1\r\nHost: internal.example\r\n\r\n"
        )
        self.assertTrue(answer.startswith(b"HTTP/1.1 403"))
        self.assertIn("internal.example", self.proxy.stats.refused_hosts)

    async def test_connect_to_a_loopback_literal_is_refused(self) -> None:
        answer = await _exchange(self.proxy.port, b"CONNECT 127.0.0.1:8080 HTTP/1.1\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 403"))

    async def test_plain_http_to_a_private_name_is_refused(self) -> None:
        answer = await _exchange(
            self.proxy.port,
            b"GET http://metadata.example/latest/meta-data HTTP/1.1\r\nHost: metadata.example\r\n\r\n",
        )
        self.assertTrue(answer.startswith(b"HTTP/1.1 403"))
        self.assertEqual(self.proxy.stats.refused, 1)

    async def test_a_name_with_one_private_record_is_refused(self) -> None:
        answer = await _exchange(self.proxy.port, b"CONNECT rebinding.example:443 HTTP/1.1\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 403"))

    async def test_only_absolute_http_is_forwarded(self) -> None:
        answer = await _exchange(self.proxy.port, b"GET /relative HTTP/1.1\r\nHost: x\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 403"))


class LoopbackAsPublic(GuardPolicy):
    """Lets one name stand for a public host, so the forwarding path can run offline."""

    async def resolve(self, host: str, port: int) -> str:
        if host == "public.example":
            return "127.0.0.1"
        return await super().resolve(host, port)


class ForwardingTests(unittest.IsolatedAsyncioTestCase):
    async def test_plain_http_is_rewritten_to_origin_form_without_proxy_headers(self) -> None:
        received: list[bytes] = []

        async def origin(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            received.append(await reader.readuntil(b"\r\n\r\n"))
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            await writer.drain()
            writer.close()

        server = await asyncio.start_server(origin, "127.0.0.1", 0)
        origin_port = server.sockets[0].getsockname()[1]
        proxy = GuardProxy(LoopbackAsPublic(resolver=fake_resolver(NAMES)))
        await proxy.start()
        try:
            answer = await _exchange(
                proxy.port,
                f"GET http://public.example:{origin_port}/a?b=1 HTTP/1.1\r\n"
                f"Host: public.example\r\nProxy-Connection: keep-alive\r\n\r\n".encode(),
            )
        finally:
            await proxy.close()
            server.close()
        self.assertTrue(answer.startswith(b"HTTP/1.1 200"))
        self.assertTrue(received[0].startswith(b"GET /a?b=1 HTTP/1.1\r\n"))
        self.assertNotIn(b"Proxy-Connection", received[0])
        self.assertIn(b"Connection: close", received[0])


if __name__ == "__main__":
    unittest.main()
