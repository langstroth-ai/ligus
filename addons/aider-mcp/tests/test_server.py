"""Unit tests for addons/aider-mcp argument hygiene and read-only guarantees."""

from __future__ import annotations

import os
import tempfile
import unittest
from unittest.mock import patch

from aider_mcp import server


class AiderMcpSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._old_cwd = os.getcwd()
        os.chdir(self._tmp.name)
        os.makedirs("src", exist_ok=True)
        with open("src/app.py", "w", encoding="utf-8") as f:
            f.write("print('hi')\n")

    def tearDown(self) -> None:
        os.chdir(self._old_cwd)
        self._tmp.cleanup()

    def test_aider_edit_rejects_flag_injection_and_path_traversal(self) -> None:
        with patch.object(server, "_run_aider") as mock_run:
            for bad in ["--test-cmd=id", "-c", "/etc/passwd", "../outside.py", "src/../../outside.py"]:
                res = server._call_aider_edit({"files": [bad], "prompt": "edit"})
                mock_run.assert_not_called()
                text = res["content"][0]["text"]
                self.assertIn("invalid", text.lower(), f"expected rejection for {bad!r}, got {text!r}")

    def test_aider_edit_separates_files_with_double_dash(self) -> None:
        with patch.object(server, "_run_aider", return_value=server._text_block("ok")) as mock_run:
            server._call_aider_edit({"files": ["src/app.py"], "prompt": "fix bug", "auto_commit": False})
            mock_run.assert_called_once()
            cli = mock_run.call_args[0][0]
            self.assertIn("--", cli)
            dd = cli.index("--")
            self.assertEqual(cli[dd + 1 :], ["src/app.py"])

    def test_aider_review_is_genuinely_read_only_and_rejects_bad_paths(self) -> None:
        with patch.object(server, "_run_aider") as mock_run:
            for bad in ["--lint-cmd=id", "/etc/passwd", "../secret.txt"]:
                res = server._call_aider_review({"file": bad, "focus": "security"})
                mock_run.assert_not_called()
                self.assertIn("invalid", res["content"][0]["text"].lower())

        with patch.object(server, "_run_aider", return_value=server._text_block("ok")) as mock_run:
            server._call_aider_review({"file": "src/app.py", "focus": "security"})
            mock_run.assert_called_once()
            cli = mock_run.call_args[0][0]
            self.assertIn("--chat-mode", cli)
            self.assertEqual(cli[cli.index("--chat-mode") + 1], "ask")
            self.assertIn("--dry-run", cli)
            self.assertNotIn("--yes-always", cli)
            self.assertIn("--", cli)
            self.assertEqual(cli[cli.index("--") + 1 :], ["src/app.py"])


if __name__ == "__main__":
    unittest.main()
