"""Unit tests for addons/aider-mcp argument hygiene and read-only guarantees."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import MagicMock, patch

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


def _fake_proc(stdout: str = "done", returncode: int = 0) -> MagicMock:
    proc = MagicMock()
    proc.pid = 4242
    proc.returncode = returncode
    proc.communicate.return_value = (stdout, "")
    return proc


class AiderMcpRunTests(unittest.TestCase):
    def test_run_aider_gives_no_stdin_and_a_timeout(self) -> None:
        proc = _fake_proc()
        with patch.dict(os.environ, {}, clear=False), patch.object(
            server.subprocess, "Popen", return_value=proc
        ) as popen:
            os.environ.pop(server.TIMEOUT_ENV, None)
            res = server._run_aider(["--undo"], cwd="/some/dir")
        kwargs = popen.call_args.kwargs
        self.assertIs(kwargs["stdin"], subprocess.DEVNULL)
        self.assertEqual(kwargs["cwd"], "/some/dir")
        proc.communicate.assert_called_once_with(timeout=server.DEFAULT_TIMEOUT_SECONDS)
        self.assertEqual(res["content"][0]["text"], "done")

    def test_run_aider_timeout_kills_and_reports(self) -> None:
        proc = _fake_proc()
        proc.communicate.side_effect = [subprocess.TimeoutExpired("aider", 600), ("", "")]
        with patch.object(server.subprocess, "Popen", return_value=proc), patch.object(
            server, "_kill_process_tree"
        ) as kill:
            res = server._run_aider(["--undo"], cwd="/some/dir")
        kill.assert_called_once_with(proc)
        text = res["content"][0]["text"]
        self.assertIn("timed out", text)
        self.assertIn(server.TIMEOUT_ENV, text)
        self.assertEqual(set(res), {"content"})

    def test_kill_process_tree_signals_the_group(self) -> None:
        proc = _fake_proc()
        with patch.object(server.os, "name", "posix"), patch.object(
            server.os, "killpg", create=True
        ) as killpg, patch.object(server.signal, "SIGKILL", 9, create=True):
            server._kill_process_tree(proc)
        killpg.assert_called_once_with(proc.pid, 9)
        proc.kill.assert_not_called()

    def test_timeout_really_stops_a_hung_child(self) -> None:
        # A stand-in for aider that starts a grandchild holding the output
        # pipe, then hangs.
        hang = (
            "import subprocess, sys, time; "
            "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); "
            "time.sleep(60)"
        )
        start = time.monotonic()
        with patch.dict(os.environ, {"AIDER_BINARY": sys.executable, server.TIMEOUT_ENV: "1"}):
            res = server._run_aider(["-c", hang])
        self.assertLess(time.monotonic() - start, 5)
        self.assertIn("timed out after 1 s", res["content"][0]["text"])

    def test_timeout_env_override_and_validation(self) -> None:
        cases = {
            "30": 30.0,
            "2.5": 2.5,
            "0": server.DEFAULT_TIMEOUT_SECONDS,
            "-5": server.DEFAULT_TIMEOUT_SECONDS,
            "abc": server.DEFAULT_TIMEOUT_SECONDS,
            "inf": server.DEFAULT_TIMEOUT_SECONDS,
            "nan": server.DEFAULT_TIMEOUT_SECONDS,
            "": server.DEFAULT_TIMEOUT_SECONDS,
        }
        for raw, want in cases.items():
            with patch.dict(os.environ, {server.TIMEOUT_ENV: raw}), patch.object(server.sys, "stderr"):
                self.assertEqual(server._timeout_seconds(), want, raw)
        proc = _fake_proc()
        with patch.dict(os.environ, {server.TIMEOUT_ENV: "45"}), patch.object(
            server.subprocess, "Popen", return_value=proc
        ):
            server._run_aider(["--undo"])
        proc.communicate.assert_called_once_with(timeout=45.0)


class AiderMcpWorkspaceDirTests(unittest.TestCase):
    """Paths are validated against the directory aider runs in, not the
    server's own working directory."""

    def setUp(self) -> None:
        self._ws = tempfile.TemporaryDirectory()
        self._other = tempfile.TemporaryDirectory()
        self._old_cwd = os.getcwd()
        os.makedirs(os.path.join(self._ws.name, "src"))
        with open(os.path.join(self._ws.name, "src", "app.py"), "w", encoding="utf-8") as f:
            f.write("print('hi')\n")
        # In the server's cwd, "escape" points outside; in the workspace it is a
        # plain directory.
        os.makedirs(os.path.join(self._ws.name, "escape"))
        os.symlink(tempfile.gettempdir(), os.path.join(self._other.name, "escape"))
        # And the reverse: a link that escapes only inside the workspace.
        os.symlink(tempfile.gettempdir(), os.path.join(self._ws.name, "link"))
        os.makedirs(os.path.join(self._other.name, "link"))
        os.chdir(self._other.name)

    def tearDown(self) -> None:
        os.chdir(self._old_cwd)
        self._ws.cleanup()
        self._other.cleanup()

    def test_edit_validates_and_runs_in_the_same_dir(self) -> None:
        with patch.object(server, "_workspace_dir", return_value=self._ws.name), patch.object(
            server, "_run_aider", return_value=server._text_block("ok")
        ) as mock_run:
            server._call_aider_edit({"files": ["escape/x.py"], "prompt": "edit"})
            mock_run.assert_called_once()
            self.assertEqual(mock_run.call_args.kwargs["cwd"], self._ws.name)
            mock_run.reset_mock()
            res = server._call_aider_edit({"files": ["link/x.py"], "prompt": "edit"})
            mock_run.assert_not_called()
            self.assertIn("escapes workspace", res["content"][0]["text"])

    def test_review_validates_and_runs_in_the_same_dir(self) -> None:
        with patch.object(server, "_workspace_dir", return_value=self._ws.name), patch.object(
            server, "_run_aider", return_value=server._text_block("ok")
        ) as mock_run:
            server._call_aider_review({"file": "src/app.py"})
            self.assertEqual(mock_run.call_args.kwargs["cwd"], self._ws.name)
            mock_run.reset_mock()
            res = server._call_aider_review({"file": "link/secret.txt"})
            mock_run.assert_not_called()
            self.assertIn("escapes workspace", res["content"][0]["text"])

    def test_commit_and_undo_run_in_the_workspace_dir(self) -> None:
        with patch.object(server, "_workspace_dir", return_value=self._ws.name), patch.object(
            server, "_run_aider", return_value=server._text_block("ok")
        ) as mock_run:
            server._call_aider_commit({})
            self.assertEqual(mock_run.call_args.kwargs["cwd"], self._ws.name)
            server._call_aider_undo({})
            self.assertEqual(mock_run.call_args.kwargs["cwd"], self._ws.name)


if __name__ == "__main__":
    unittest.main()
