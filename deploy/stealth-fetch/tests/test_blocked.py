"""`blocked` reads the visible page, not the scripts a page that got through still carries."""

from __future__ import annotations

import unittest

from fetch_one import looks_blocked


class BlockedTests(unittest.TestCase):
    def test_a_challenge_page_is_blocked(self) -> None:
        self.assertTrue(looks_blocked(403, "Just a moment...", "Performing security verification"))
        self.assertTrue(looks_blocked(200, "Just a moment...", ""))
        self.assertTrue(looks_blocked(429, None, "Too many requests"))

    def test_a_page_that_got_through_is_not(self) -> None:
        self.assertFalse(looks_blocked(200, "nowsecure.nl", "NOWSECURE\n\n### by nodriver"))
        self.assertFalse(looks_blocked(503, "Maintenance", "Back soon."))


if __name__ == "__main__":
    unittest.main()
