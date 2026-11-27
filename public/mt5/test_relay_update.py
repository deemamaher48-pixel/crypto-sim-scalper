"""Self-update regressions without live credentials or a running VPS."""
import ast
import ctypes
import json
import os
import shutil
import tempfile
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock


class RelayUpdateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "state").mkdir()
        self.target = self.root / "relay_simple.py"
        self.source = Path(__file__).with_name("relay_simple.py").read_bytes()
        self.target.write_bytes(self.source)
        self.download = MagicMock()
        self.download.return_value.__enter__.return_value.read.return_value = self.source
        self.child = MagicMock()
        self.child.poll.return_value = None
        self.launch = MagicMock(return_value=self.child)
        kernel = SimpleNamespace(OpenProcess=MagicMock(return_value=1),
                                 WaitForSingleObject=MagicMock(return_value=0), CloseHandle=MagicMock())
        self.kernel = kernel
        self.env = {"__file__": str(self.target), "Path": Path, "HOME": self.root,
                    "PENDING_RESULTS": self.root / "state" / "results.json",
                    "SITE": "https://crypto-sim-scalper.lovable.app", "ast": ast,
                    "urllib": SimpleNamespace(request=SimpleNamespace(Request=urllib.request.Request, urlopen=self.download)),
                    "time": SimpleNamespace(time_ns=lambda: 123, monotonic=lambda: 0, sleep=MagicMock()),
                    "os": os, "shutil": shutil, "json": json,
                    "sys": SimpleNamespace(executable="python"),
                    "ctypes": SimpleNamespace(c_void_p=ctypes.c_void_p, c_ulong=ctypes.c_ulong, windll=SimpleNamespace(kernel32=kernel)),
                    "subprocess": SimpleNamespace(Popen=self.launch)}
        names = {"task_update_relay", "supervise_update", "update_result", "jload", "jsave"}
        nodes = [n for n in ast.parse(self.source).body if isinstance(n, ast.FunctionDef) and n.name in names]
        exec(compile(ast.Module(body=nodes, type_ignores=[]), "relay", "exec"), self.env)

    def test_download_fixed_asset_without_credentials_and_validate_before_swap(self):
        self.env["task_update_relay"]()
        request = self.download.call_args.args[0]
        self.assertEqual(request.full_url, "https://crypto-sim-scalper.lovable.app/mt5/relay_simple.py?v=123")
        self.assertIsNotNone(request.get_header("User-agent"))
        self.assertIsNone(request.get_header("Authorization"))
        self.assertEqual(self.target.read_bytes(), self.source)
        self.assertEqual(self.target.with_suffix(".new.py").read_bytes(), self.source)
        self.launch.assert_not_called()

    def test_invalid_source_preserves_current_relay(self):
        self.download.return_value.__enter__.return_value.read.return_value = b"x" * 2200
        with self.assertRaises(ValueError):
            self.env["task_update_relay"]()
        self.assertEqual(self.target.read_bytes(), self.source)
        self.assertFalse(self.target.with_suffix(".new.py").exists())

    def test_success_requires_child_ready_signal_and_keeps_backup(self):
        self.env["task_update_relay"]()
        ready = self.root / "state" / "update_abc.ready"
        self.launch.side_effect = lambda *a, **k: (ready.write_text("ready"), self.child)[1]
        self.env["supervise_update"]("12", "abc")
        self.assertEqual(self.target.with_suffix(".py.bak").read_bytes(), self.source)
        self.launch.assert_called_once()
        self.child.terminate.assert_not_called()

    def test_failed_start_rolls_back_and_restarts_old_relay(self):
        self.env["task_update_relay"]()
        self.child.poll.return_value = 1
        self.env["supervise_update"]("12", "abc")
        self.assertEqual(self.target.read_bytes(), self.source)
        self.assertEqual(self.launch.call_count, 2)
        result = json.loads(self.env["PENDING_RESULTS"].read_text())["vps:abc"]
        self.assertFalse(result["success"])
        self.assertEqual(self.launch.call_args.args[0], ["python", str(self.target)])

    def test_parent_still_running_never_starts_duplicate(self):
        self.env["task_update_relay"]()
        self.kernel.WaitForSingleObject.return_value = 258
        self.env["supervise_update"]("12", "abc")
        self.launch.assert_not_called()
        self.assertEqual(self.target.read_bytes(), self.source)


if __name__ == "__main__":
    unittest.main()