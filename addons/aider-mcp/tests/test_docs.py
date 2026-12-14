"""The docs must say how aider-mcp's settings actually reach it under Ligus.

Ligus starts stdio MCP servers with an allow-listed environment
(`ligus-core` `process_util::child_env`), so an `AIDER_*` variable exported
in the shell or service never reaches aider-mcp, and Ligus's own per-call
limit (`LIGUS_MCP_CALL_TIMEOUT_SECS`, 600 s) caps every aider run anyway.
"""

from __future__ import annotations

import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]
README = ROOT / "addons" / "aider-mcp" / "README.md"
DOCS = [
    README,
    ROOT / "docs-site" / "docs" / "ligus" / "addons" / "mcp.md",
    *sorted((ROOT / "docs" / "release-notes").glob("*.md")),
]


class AiderMcpDocsTests(unittest.TestCase):
    def test_timeout_mentions_ligus_call_limit(self) -> None:
        # Every mention of aider's limit sits near Ligus's own call limit,
        # which has to be raised with it.
        for path in DOCS:
            text = path.read_text(encoding="utf-8")
            for m in re.finditer("AIDER_MCP_TIMEOUT_SECONDS", text):
                near = text[max(0, m.start() - 1000) : m.end() + 1000]
                with self.subTest(path=str(path.relative_to(ROOT)), at=m.start()):
                    self.assertIn("LIGUS_MCP_CALL_TIMEOUT_SECS", near)

    def test_readme_does_not_tell_users_to_export_aider_settings(self) -> None:
        text = README.read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"export\s+AIDER_", text))
        self.assertNotIn("inherits the env", text)

    def test_readme_env_wrapper_example_runs_aider_mcp(self) -> None:
        text = README.read_text(encoding="utf-8")
        m = re.search(r'command = "env"\nargs = \[(.*)\]', text)
        self.assertIsNotNone(m, "README has no `command = \"env\"` example")
        args = re.findall(r'"([^"]*)"', m.group(1))
        self.assertEqual(args[-1], "aider-mcp")
        self.assertIn("AIDER_MCP_TIMEOUT_SECONDS=1200", args)


if __name__ == "__main__":
    unittest.main()
